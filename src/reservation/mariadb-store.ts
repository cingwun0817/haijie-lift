import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import {
  UniqueViolationError,
  type Admin,
  type LiftPatch,
  type SitePatch,
  type Store,
  type UniqueField,
  type UserPatch,
} from "./store";
import { datesOf, summarizeReservation, type ReservationHeader } from "./reservation-days";
import { TRANSACTION_RETRIES, withTransactionRetry } from "./transaction-retry";
import type {
  Actor,
  ActorRole,
  AuditAction,
  AuditEntry,
  AuditTarget,
  Channel,
  Lift,
  LiftStatus,
  RegistrationDraft,
  RepairReport,
  RepairStatus,
  DayCancelReason,
  Reservation,
  ReservationDay,
  ReservationNotification,
  ReservationStatus,
  Role,
  Trade,
  Site,
  SiteStatus,
  UnchargedFine,
  UnchargedViolation,
  User,
  UserStatus,
} from "./types";

type Db = Pool | PoolConnection;

type SiteRow = RowDataPacket & { id: number; name: string; status: SiteStatus };
type LiftRow = RowDataPacket & {
  id: number;
  site_id: number;
  serial_number: string;
  code: string | null;
  name: string;
  note: string;
  status: LiftStatus;
};
type UserRow = RowDataPacket & {
  id: number;
  line_user_id: string;
  name: string;
  phone: string | null;
  trade: Trade | null;
  status: UserStatus;
  role: Role;
  note: string;
  created_at: Date;
};
type RegistrationDraftRow = RowDataPacket & {
  line_user_id: string;
  name: string;
  phone: string | null;
  updated_at: Date;
};
type ReservationRow = RowDataPacket & {
  id: number;
  start_date: string;
  end_date: string;
  lift_id: number;
  site_id: number;
  lift_code: string;
  lift_serial_number: string;
  user_id: number;
  created_at: Date;
  created_by_type: Actor["type"];
  created_by_id: number;
  note: string;
  split_from_id: number | null;
};
type ReservationDayRow = RowDataPacket & {
  reservation_id: number;
  date: string;
  lift_id: number;
  site_id: number;
  user_id: number;
  status: ReservationStatus;
  cancel_reason: DayCancelReason | null;
  cancelled_at: Date | null;
  cancelled_by_type: Actor["type"] | null;
  cancelled_by_id: number | null;
};
type NotificationRow = RowDataPacket & {
  id: number;
  reservation_id: number;
  event: ReservationNotification["event"];
  result: ReservationNotification["result"];
  occurred_at: Date;
};
type RepairRow = RowDataPacket & {
  id: number;
  lift_id: number;
  site_id: number;
  reporter_id: number;
  description: string;
  status: RepairStatus;
  created_at: Date;
  resolution: string;
  resolved_at: Date | null;
  resolved_by_type: Actor["type"] | null;
  resolved_by_id: number | null;
};
type UnchargedRow = RowDataPacket & {
  id: number;
  lift_id: number;
  site_id: number;
  lift_code: string;
  usage_date: string;
  user_id: number;
  reporter_id: number;
  reported_at: Date;
  revoked_at: Date | null;
  revoked_by_type: Actor["type"] | null;
  revoked_by_id: number | null;
  revoke_reason: string | null;
};
type FineRow = RowDataPacket & {
  id: number;
  user_id: number;
  month: string;
  note: string;
  marked_at: Date;
  marked_by_type: Actor["type"];
  marked_by_id: number;
  cancelled_at: Date | null;
  cancelled_by_type: Actor["type"] | null;
  cancelled_by_id: number | null;
  cancel_reason: string | null;
};
type AdminRow = RowDataPacket & { id: number; username: string; password_hash: string };
type AuditRow = RowDataPacket & {
  id: number | string;
  occurred_at: Date;
  actor_type: Actor["type"];
  actor_id: number;
  actor_role: ActorRole;
  channel: Channel;
  action: AuditAction;
  target_type: AuditTarget["type"];
  target_id: number;
  summary: string | Record<string, unknown>;
};

const SITE_COLUMNS = "id, name, status";
const LIFT_COLUMNS = "id, site_id, serial_number, code, name, note, status";
const USER_COLUMNS = "id, line_user_id, name, phone, trade, status, role, note, created_at";
// DATE 欄位以字串讀回，不經過 JavaScript 的 Date（會受時區影響）
const RESERVATION_COLUMNS =
  "id, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date, " +
  "lift_id, site_id, lift_code, lift_serial_number, user_id, created_at, created_by_type, created_by_id, note, split_from_id";
const DAY_COLUMNS =
  "reservation_id, DATE_FORMAT(date, '%Y-%m-%d') AS date, lift_id, site_id, user_id, status, cancel_reason, " +
  "cancelled_at, cancelled_by_type, cancelled_by_id";

function toUser(r: UserRow): User {
  return {
    id: r.id,
    lineUserId: r.line_user_id,
    name: r.name,
    phone: r.phone,
    trade: r.trade,
    status: r.status,
    role: r.role,
    note: r.note,
    createdAt: r.created_at,
  };
}

function toRegistrationDraft(r: RegistrationDraftRow): RegistrationDraft {
  return { lineUserId: r.line_user_id, name: r.name, phone: r.phone, updatedAt: r.updated_at };
}

function toSite(r: SiteRow): Site {
  return { id: r.id, name: r.name, status: r.status };
}

function toLift(r: LiftRow): Lift {
  return {
    id: r.id,
    siteId: r.site_id,
    serialNumber: r.serial_number,
    code: r.code,
    name: r.name,
    note: r.note,
    status: r.status,
  };
}

function toAdmin(r: AdminRow): Admin {
  return { id: r.id, username: r.username, passwordHash: r.password_hash };
}

function toActor(type: Actor["type"], id: number): Actor {
  return type === "admin" ? { type: "admin", adminId: id } : { type: "user", userId: id };
}

function actorId(actor: Actor): number {
  return actor.type === "admin" ? actor.adminId : actor.userId;
}

function toReservationHeader(r: ReservationRow): ReservationHeader {
  return {
    id: r.id,
    startDate: r.start_date,
    endDate: r.end_date,
    liftId: r.lift_id,
    siteId: r.site_id,
    liftCode: r.lift_code,
    liftSerialNumber: r.lift_serial_number,
    userId: r.user_id,
    createdAt: r.created_at,
    createdBy: toActor(r.created_by_type, r.created_by_id),
    note: r.note,
    splitFromId: r.split_from_id,
  };
}

function toReservationDay(r: ReservationDayRow): ReservationDay {
  return {
    reservationId: r.reservation_id,
    date: r.date,
    liftId: r.lift_id,
    siteId: r.site_id,
    userId: r.user_id,
    status: r.status,
    cancelReason: r.cancel_reason,
    cancelledAt: r.cancelled_at,
    cancelledBy:
      r.cancelled_by_type && r.cancelled_by_id !== null ? toActor(r.cancelled_by_type, r.cancelled_by_id) : null,
  };
}

const REPAIR_COLUMNS =
  "id, lift_id, site_id, reporter_id, description, status, created_at, resolution, resolved_at, resolved_by_type, resolved_by_id";

function toRepairReport(r: RepairRow): RepairReport {
  return {
    id: r.id,
    liftId: r.lift_id,
    siteId: r.site_id,
    reporterId: r.reporter_id,
    description: r.description,
    status: r.status,
    createdAt: r.created_at,
    resolution: r.resolution,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by_type && r.resolved_by_id !== null ? toActor(r.resolved_by_type, r.resolved_by_id) : null,
  };
}

const UNCHARGED_COLUMNS =
  "id, lift_id, site_id, lift_code, DATE_FORMAT(usage_date, '%Y-%m-%d') AS usage_date, user_id, reporter_id, reported_at, " +
  "revoked_at, revoked_by_type, revoked_by_id, revoke_reason";

function toUnchargedViolation(r: UnchargedRow): UnchargedViolation {
  return {
    id: r.id,
    liftId: r.lift_id,
    siteId: r.site_id,
    liftCode: r.lift_code,
    usageDate: r.usage_date,
    userId: r.user_id,
    reporterId: r.reporter_id,
    reportedAt: r.reported_at,
    revokedAt: r.revoked_at,
    revokedBy: r.revoked_by_type && r.revoked_by_id !== null ? toActor(r.revoked_by_type, r.revoked_by_id) : null,
    revokeReason: r.revoke_reason,
  };
}

const FINE_COLUMNS =
  "id, user_id, month, note, marked_at, marked_by_type, marked_by_id, cancelled_at, cancelled_by_type, cancelled_by_id, cancel_reason";

function toUnchargedFine(r: FineRow): UnchargedFine {
  return {
    id: r.id,
    userId: r.user_id,
    month: r.month,
    note: r.note,
    markedAt: r.marked_at,
    markedBy: toActor(r.marked_by_type, r.marked_by_id),
    cancelledAt: r.cancelled_at,
    cancelledBy: r.cancelled_by_type && r.cancelled_by_id !== null ? toActor(r.cancelled_by_type, r.cancelled_by_id) : null,
    cancelReason: r.cancel_reason,
  };
}

function toAuditEntry(r: AuditRow): AuditEntry {
  return {
    id: Number(r.id),
    occurredAt: r.occurred_at,
    actor: toActor(r.actor_type, r.actor_id),
    actorRole: r.actor_role,
    channel: r.channel,
    action: r.action,
    target: { type: r.target_type, id: r.target_id } as AuditTarget,
    // MariaDB 的 JSON 是 LONGTEXT 的別名，讀回來是字串
    summary: typeof r.summary === "string" ? JSON.parse(r.summary) : r.summary,
  };
}

function isDuplicateEntry(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "ER_DUP_ENTRY";
}

/** 資料庫回報唯一索引重複時，換成 field 的唯一性錯誤 */
async function rethrowUnique<T>(field: UniqueField, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isDuplicateEntry(err)) throw new UniqueViolationError(field);
    throw err;
  }
}

/**
 * 自走車表有兩個唯一索引：uq_lifts_site_code（車號）和 uq_lifts_site_serial（同廠區未除役的出廠序號），
 * 依錯誤訊息裡的索引名稱分辨是哪一個重複
 */
async function rethrowLiftUnique<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isDuplicateEntry(err)) throw err;
    const message = (err as { sqlMessage?: string; message?: string }).sqlMessage ?? (err as Error).message ?? "";
    throw new UniqueViolationError(message.includes("uq_lifts_site_serial") ? "serialNumber" : "code");
  }
}

/** LiftPatch 的鍵對應的資料表欄位；只有這些欄位能更新 */
const LIFT_PATCH_COLUMNS: Record<keyof LiftPatch, string> = {
  siteId: "site_id",
  serialNumber: "serial_number",
  code: "code",
  name: "name",
  note: "note",
  status: "status",
};

/**
 * inTransaction：db 是交易中的連線。不在交易中時，要寫好幾個資料表的操作（例如建立預約和它的每一天）
 * 另外開一個交易執行，確保整筆成立或不成立。
 */
function bind(db: Db, transaction: Store["transaction"], inTransaction: boolean): Store {
  const sites: Store["sites"] = {
    async insert(input) {
      const [res] = await rethrowUnique("siteName", () =>
        db.query<ResultSetHeader>("INSERT INTO sites (name, status) VALUES (?, ?)", [input.name, input.status]),
      );
      return { id: res.insertId, ...input };
    },
    async update(id, patch: SitePatch) {
      const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
      if (entries.length > 0) {
        // 欄位名稱來自 SitePatch 的固定鍵（name、status），和資料表欄位同名
        const sets = entries.map(([k]) => `${k} = ?`).join(", ");
        await rethrowUnique("siteName", () =>
          db.query(`UPDATE sites SET ${sets} WHERE id = ?`, [...entries.map(([, v]) => v), id]),
        );
      }
      return sites.findById(id);
    },
    async findById(id) {
      const [rows] = await db.query<SiteRow[]>(`SELECT ${SITE_COLUMNS} FROM sites WHERE id = ?`, [id]);
      return rows[0] ? toSite(rows[0]) : null;
    },
    async lock(id) {
      // 鎖定讀取讀的是最新已提交的資料，不會建立交易的讀取快照
      const [rows] = await db.query<SiteRow[]>(`SELECT ${SITE_COLUMNS} FROM sites WHERE id = ? FOR UPDATE`, [id]);
      return rows[0] ? toSite(rows[0]) : null;
    },
    async findByName(name) {
      const [rows] = await db.query<SiteRow[]>(`SELECT ${SITE_COLUMNS} FROM sites WHERE name = ?`, [name]);
      return rows[0] ? toSite(rows[0]) : null;
    },
    async list() {
      const [rows] = await db.query<SiteRow[]>(`SELECT ${SITE_COLUMNS} FROM sites ORDER BY name, id`);
      return rows.map(toSite);
    },
  };

  const lifts: Store["lifts"] = {
    async insert(input) {
      const [res] = await rethrowLiftUnique(() =>
        db.query<ResultSetHeader>("INSERT INTO lifts (site_id, serial_number, code, name, note, status) VALUES (?, ?, ?, ?, ?, ?)", [
          input.siteId,
          input.serialNumber,
          input.code,
          input.name,
          input.note,
          input.status,
        ]),
      );
      return { id: res.insertId, ...input };
    },
    async update(id, patch: LiftPatch) {
      const entries = (Object.keys(LIFT_PATCH_COLUMNS) as (keyof LiftPatch)[])
        .filter((k) => patch[k] !== undefined)
        .map((k) => [LIFT_PATCH_COLUMNS[k], patch[k]] as const);
      if (entries.length > 0) {
        // 欄位名稱來自 LIFT_PATCH_COLUMNS 的固定對照，不是使用者輸入
        const sets = entries.map(([column]) => `${column} = ?`).join(", ");
        await rethrowLiftUnique(() =>
          db.query(`UPDATE lifts SET ${sets} WHERE id = ?`, [...entries.map(([, v]) => v), id]),
        );
      }
      return lifts.findById(id);
    },
    async findById(id) {
      const [rows] = await db.query<LiftRow[]>(`SELECT ${LIFT_COLUMNS} FROM lifts WHERE id = ?`, [id]);
      return rows[0] ? toLift(rows[0]) : null;
    },
    async lock(id) {
      // 鎖定讀取讀的是最新已提交的資料，不會建立交易的讀取快照
      const [rows] = await db.query<LiftRow[]>(`SELECT ${LIFT_COLUMNS} FROM lifts WHERE id = ? FOR UPDATE`, [id]);
      return rows[0] ? toLift(rows[0]) : null;
    },
    async findByCode(siteId, code) {
      const [rows] = await db.query<LiftRow[]>(`SELECT ${LIFT_COLUMNS} FROM lifts WHERE site_id = ? AND code = ?`, [
        siteId,
        code,
      ]);
      return rows[0] ? toLift(rows[0]) : null;
    },
    async listBySerialNumber(serialNumber) {
      const [rows] = await db.query<LiftRow[]>(`SELECT ${LIFT_COLUMNS} FROM lifts WHERE serial_number = ? ORDER BY id`, [serialNumber]);
      return rows.map(toLift);
    },
    async list() {
      // 沒有車號（進場檢查中）的排在最後
      const [rows] = await db.query<LiftRow[]>(`SELECT ${LIFT_COLUMNS} FROM lifts ORDER BY code IS NULL, code, id`);
      return rows.map(toLift);
    },
  };

  const users: Store["users"] = {
    async insert(input) {
      const user = { ...input, phone: input.phone ?? null, trade: input.trade ?? null };
      const [res] = await rethrowUnique("lineUserId", () =>
        db.query<ResultSetHeader>(
          "INSERT INTO users (line_user_id, name, phone, trade, status, role, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [user.lineUserId, user.name, user.phone, user.trade, user.status, user.role, user.note, user.createdAt],
        ),
      );
      return structuredClone({ id: res.insertId, ...user });
    },
    async update(id, patch: UserPatch) {
      const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
      if (entries.length > 0) {
        // 欄位名稱來自 UserPatch 的固定鍵（name、note、status、role、phone、trade），和資料表欄位同名
        const sets = entries.map(([k]) => `${k} = ?`).join(", ");
        await db.query(`UPDATE users SET ${sets} WHERE id = ?`, [...entries.map(([, v]) => v), id]);
      }
      return users.findById(id);
    },
    async findById(id) {
      const [rows] = await db.query<UserRow[]>(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, [id]);
      return rows[0] ? toUser(rows[0]) : null;
    },
    async lock(id) {
      // 鎖定讀取讀的是最新已提交的資料，不會建立交易的讀取快照
      const [rows] = await db.query<UserRow[]>(`SELECT ${USER_COLUMNS} FROM users WHERE id = ? FOR UPDATE`, [id]);
      return rows[0] ? toUser(rows[0]) : null;
    },
    async findByLineUserId(lineUserId) {
      const [rows] = await db.query<UserRow[]>(`SELECT ${USER_COLUMNS} FROM users WHERE line_user_id = ?`, [
        lineUserId,
      ]);
      return rows[0] ? toUser(rows[0]) : null;
    },
    async list() {
      const [rows] = await db.query<UserRow[]>(`SELECT ${USER_COLUMNS} FROM users ORDER BY id`);
      return rows.map(toUser);
    },
  };

  const registrationDrafts: Store["registrationDrafts"] = {
    async save(draft) {
      await db.query(
        `INSERT INTO registration_drafts (line_user_id, name, phone, updated_at) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), phone = VALUES(phone), updated_at = VALUES(updated_at)`,
        [draft.lineUserId, draft.name, draft.phone, draft.updatedAt],
      );
      return structuredClone(draft);
    },
    async findByLineUserId(lineUserId) {
      const [rows] = await db.query<RegistrationDraftRow[]>(
        "SELECT line_user_id, name, phone, updated_at FROM registration_drafts WHERE line_user_id = ?",
        [lineUserId],
      );
      return rows[0] ? toRegistrationDraft(rows[0]) : null;
    },
    async delete(lineUserId) {
      await db.query("DELETE FROM registration_drafts WHERE line_user_id = ?", [lineUserId]);
    },
  };

  /** 從主表的列讀出每一天，組成完整的預約；lock 時一併鎖住每一天 */
  async function hydrate(rows: ReservationRow[], lock = false): Promise<Reservation[]> {
    if (rows.length === 0) return [];
    const [found] = await db.query<ReservationDayRow[]>(
      `SELECT ${DAY_COLUMNS} FROM reservation_days WHERE reservation_id IN (?) ORDER BY date, lift_id${lock ? " FOR UPDATE" : ""}`,
      [rows.map((r) => r.id)],
    );
    const days = found.map(toReservationDay);
    return rows.map((r) => summarizeReservation(toReservationHeader(r), days.filter((d) => d.reservationId === r.id)));
  }

  async function headerRows(id: number, lock: boolean): Promise<ReservationRow[]> {
    const [rows] = await db.query<ReservationRow[]>(
      `SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE id = ?${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
    return rows;
  }

  async function dayRows(where: string, params: unknown[], lock = false): Promise<ReservationDay[]> {
    const [rows] = await db.query<ReservationDayRow[]>(
      `SELECT ${DAY_COLUMNS} FROM reservation_days WHERE ${where} ORDER BY date, lift_id${lock ? " FOR UPDATE" : ""}`,
      params,
    );
    return rows.map(toReservationDay);
  }

  // 下面的寫入都只用鎖定讀取（MariaDB 的一般讀取會建立讀取快照，之後的鎖定讀取會衝突）
  const reservations: Store["reservations"] = {
    async insert(input) {
      if (!inTransaction) return transaction((tx) => tx.reservations.insert(input));
      const [res] = await db.query<ResultSetHeader>(
        `INSERT INTO reservations
          (start_date, end_date, lift_id, site_id, lift_code, lift_serial_number, user_id, created_at, created_by_type, created_by_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.startDate,
          input.endDate,
          input.liftId,
          input.siteId,
          input.liftCode,
          input.liftSerialNumber,
          input.userId,
          input.createdAt,
          input.createdBy.type,
          actorId(input.createdBy),
          input.note ?? "",
        ],
      );
      const id = res.insertId;
      const dates = datesOf({ from: input.startDate, to: input.endDate });
      await rethrowUnique("liftDate", () =>
        db.query(
          "INSERT INTO reservation_days (reservation_id, date, lift_id, site_id, user_id, status) VALUES ?",
          [dates.map((date) => [id, date, input.liftId, input.siteId, input.userId, "active"])],
        ),
      );
      const [created] = await hydrate(await headerRows(id, true), true);
      return created;
    },
    async findById(id) {
      const [r] = await hydrate(await headerRows(id, false));
      return r ?? null;
    },
    async lock(id) {
      const [r] = await hydrate(await headerRows(id, true), true);
      return r ?? null;
    },
    async days(id) {
      return dayRows("reservation_id = ?", [id]);
    },
    async cancelDays(id, range, cancellation) {
      if (!inTransaction) return transaction((tx) => tx.reservations.cancelDays(id, range, cancellation));
      const targets = await dayRows("reservation_id = ? AND status = 'active' AND date BETWEEN ? AND ?", [id, range.from, range.to], true);
      if (targets.length === 0) return [];
      const { at, by, reason } = cancellation;
      await db.query(
        `UPDATE reservation_days SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, cancelled_by_type = ?, cancelled_by_id = ?
         WHERE reservation_id = ? AND status = 'active' AND date BETWEEN ? AND ?`,
        [reason, at, by.type, actorId(by), id, range.from, range.to],
      );
      return dayRows("reservation_id = ? AND date IN (?)", [id, targets.map((d) => d.date)], true);
    },
    async split(id, range, to, meta) {
      if (!inTransaction) return transaction((tx) => tx.reservations.split(id, range, to, meta));
      const [header] = await headerRows(id, true);
      if (!header) return null;
      const moving = await dayRows("reservation_id = ? AND date BETWEEN ? AND ?", [id, range.from, range.to], true);
      if (moving.length === 0) return null;
      const [res] = await db.query<ResultSetHeader>(
        `INSERT INTO reservations
          (start_date, end_date, lift_id, site_id, lift_code, lift_serial_number, user_id, created_at, created_by_type, created_by_id, note, split_from_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          moving[0].date,
          moving[moving.length - 1].date,
          to.liftId,
          to.siteId,
          to.liftCode,
          to.liftSerialNumber,
          header.user_id,
          meta.createdAt,
          meta.createdBy.type,
          actorId(meta.createdBy),
          header.note,
          id,
        ],
      );
      await rethrowUnique("liftDate", () =>
        db.query(
          "UPDATE reservation_days SET reservation_id = ?, lift_id = ?, site_id = ? WHERE reservation_id = ? AND date BETWEEN ? AND ?",
          [res.insertId, to.liftId, to.siteId, id, range.from, range.to],
        ),
      );
      const rest = await dayRows("reservation_id = ?", [id], true);
      if (rest.length > 0) {
        await db.query("UPDATE reservations SET start_date = ?, end_date = ? WHERE id = ?", [rest[0].date, rest[rest.length - 1].date, id]);
      }
      const [created] = await hydrate(await headerRows(res.insertId, true), true);
      return created;
    },
    async reassign(id, to) {
      if (!inTransaction) return transaction((tx) => tx.reservations.reassign(id, to));
      const [header] = await headerRows(id, true);
      if (!header) return null;
      const days = await dayRows("reservation_id = ?", [id], true);
      if (!days.some((d) => d.status === "active")) return null;
      await rethrowUnique("liftDate", () =>
        db.query("UPDATE reservation_days SET lift_id = ?, site_id = ? WHERE reservation_id = ?", [to.liftId, to.siteId, id]),
      );
      await db.query("UPDATE reservations SET lift_id = ?, site_id = ?, lift_code = ?, lift_serial_number = ? WHERE id = ?", [
        to.liftId,
        to.siteId,
        to.liftCode,
        to.liftSerialNumber,
        id,
      ]);
      const [after] = await hydrate(await headerRows(id, true), true);
      return after;
    },
    async list(filter = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      // 日期範圍：和預約的範圍有重疊就列出
      if (filter.from !== undefined) {
        where.push("end_date >= ?");
        params.push(filter.from);
      }
      if (filter.to !== undefined) {
        where.push("start_date <= ?");
        params.push(filter.to);
      }
      if (filter.liftId !== undefined) {
        where.push("lift_id = ?");
        params.push(filter.liftId);
      }
      if (filter.userId !== undefined) {
        where.push("user_id = ?");
        params.push(filter.userId);
      }
      if (filter.siteId !== undefined) {
        where.push("site_id = ?");
        params.push(filter.siteId);
      }
      let sql = `SELECT ${RESERVATION_COLUMNS} FROM reservations${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC`;
      if (filter.limit !== undefined) {
        sql += " LIMIT ?";
        params.push(filter.limit);
      }
      const [rows] = await db.query<ReservationRow[]>(sql, params);
      return hydrate(rows);
    },
    async splitSources(ids) {
      if (ids.length === 0) return [];
      // UNION（不是 UNION ALL）去掉重複的來源
      const [rows] = await db.query<ReservationRow[]>(
        `WITH RECURSIVE chain AS (
           SELECT id, split_from_id FROM reservations WHERE id IN (?)
           UNION
           SELECT r.id, r.split_from_id FROM reservations r JOIN chain c ON r.id = c.split_from_id
         )
         SELECT id, split_from_id FROM chain ORDER BY id`,
        [ids],
      );
      return rows.map((r) => ({ id: r.id, splitFromId: r.split_from_id }));
    },
    async listActiveDays({ from, to }) {
      return dayRows("status = 'active' AND date BETWEEN ? AND ?", [from, to]);
    },
    async listActiveForUser(userId, from) {
      const [rows] = await db.query<ReservationRow[]>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
         WHERE id IN (SELECT reservation_id FROM reservation_days WHERE status = 'active' AND user_id = ? AND date >= ?)
         ORDER BY start_date, id`,
        [userId, from],
      );
      return hydrate(rows);
    },
    async lockActiveDaysForLift(liftId, from) {
      return dayRows("status = 'active' AND lift_id = ? AND date >= ?", [liftId, from], true);
    },
    async lockActiveDaysForUser(userId, from) {
      return dayRows("status = 'active' AND user_id = ? AND date >= ?", [userId, from], true);
    },
  };

  const reservationNotifications: Store["reservationNotifications"] = {
    async insert(notifications) {
      if (notifications.length === 0) return;
      // 一個 INSERT 寫入全部，整批成立或不成立；自動編號依列的順序遞增
      await db.query("INSERT INTO reservation_notifications (reservation_id, event, result, occurred_at) VALUES ?", [
        notifications.map((n) => [n.reservationId, n.event, n.result, n.occurredAt]),
      ]);
    },
    async latest(reservationIds) {
      if (reservationIds.length === 0) return [];
      // 每筆預約 id 最大的那一列；子查詢只用得到索引 (reservation_id, id)
      const [rows] = await db.query<NotificationRow[]>(
        `SELECT n.id, n.reservation_id, n.event, n.result, n.occurred_at
         FROM reservation_notifications n
         JOIN (SELECT MAX(id) AS id FROM reservation_notifications WHERE reservation_id IN (?) GROUP BY reservation_id) last ON last.id = n.id
         ORDER BY n.reservation_id`,
        [reservationIds],
      );
      return rows.map((r) => ({ id: r.id, reservationId: r.reservation_id, event: r.event, result: r.result, occurredAt: r.occurred_at }));
    },
  };

  const repairReports: Store["repairReports"] = {
    async insert(input) {
      const [res] = await db.query<ResultSetHeader>(
        `INSERT INTO repair_reports (lift_id, site_id, reporter_id, description, status, created_at, resolution)
         VALUES (?, ?, ?, ?, 'open', ?, '')`,
        [input.liftId, input.siteId, input.reporterId, input.description, input.createdAt],
      );
      return structuredClone({
        id: res.insertId,
        ...input,
        status: "open" as const,
        resolution: "",
        resolvedAt: null,
        resolvedBy: null,
      });
    },
    async findById(id) {
      const [rows] = await db.query<RepairRow[]>(`SELECT ${REPAIR_COLUMNS} FROM repair_reports WHERE id = ?`, [id]);
      return rows[0] ? toRepairReport(rows[0]) : null;
    },
    async resolve(id, { at, by, resolution }) {
      // 條件裡帶 status = 'open'：同時處理兩次時，後到的一次影響 0 列
      const [res] = await db.query<ResultSetHeader>(
        `UPDATE repair_reports SET status = 'resolved', resolution = ?, resolved_at = ?, resolved_by_type = ?, resolved_by_id = ?
         WHERE id = ? AND status = 'open'`,
        [resolution, at, by.type, actorId(by), id],
      );
      return res.affectedRows === 0 ? null : repairReports.findById(id);
    },
    async list(filter = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.status !== undefined) {
        where.push("status = ?");
        params.push(filter.status);
      }
      if (filter.siteId !== undefined) {
        where.push("site_id = ?");
        params.push(filter.siteId);
      }
      const [rows] = await db.query<RepairRow[]>(
        `SELECT ${REPAIR_COLUMNS} FROM repair_reports ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY created_at DESC, id DESC`,
        params,
      );
      return rows.map(toRepairReport);
    },
  };

  const unchargedViolations: Store["unchargedViolations"] = {
    async insert(input) {
      const [res] = await rethrowUnique("liftUsageDate", () =>
        db.query<ResultSetHeader>(
          `INSERT INTO uncharged_violations (lift_id, site_id, lift_code, usage_date, user_id, reporter_id, reported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [input.liftId, input.siteId, input.liftCode, input.usageDate, input.userId, input.reporterId, input.reportedAt],
        ),
      );
      return structuredClone({ id: res.insertId, ...input, revokedAt: null, revokedBy: null, revokeReason: null });
    },
    async findById(id) {
      const [rows] = await db.query<UnchargedRow[]>(`SELECT ${UNCHARGED_COLUMNS} FROM uncharged_violations WHERE id = ?`, [id]);
      return rows[0] ? toUnchargedViolation(rows[0]) : null;
    },
    async revoke(id, { at, by, reason }) {
      // 條件裡帶 revoked_at IS NULL：同時撤銷兩次時，後到的一次影響 0 列
      const [res] = await db.query<ResultSetHeader>(
        `UPDATE uncharged_violations SET revoked_at = ?, revoked_by_type = ?, revoked_by_id = ?, revoke_reason = ?
         WHERE id = ? AND revoked_at IS NULL`,
        [at, by.type, actorId(by), reason, id],
      );
      return res.affectedRows === 0 ? null : unchargedViolations.findById(id);
    },
    async list(filter = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.liftId !== undefined) {
        where.push("lift_id = ?");
        params.push(filter.liftId);
      }
      if (filter.userId !== undefined) {
        where.push("user_id = ?");
        params.push(filter.userId);
      }
      if (filter.from !== undefined) {
        where.push("usage_date >= ?");
        params.push(filter.from);
      }
      if (filter.to !== undefined) {
        where.push("usage_date <= ?");
        params.push(filter.to);
      }
      if (filter.revoked !== undefined) where.push(filter.revoked ? "revoked_at IS NOT NULL" : "revoked_at IS NULL");
      const [rows] = await db.query<UnchargedRow[]>(
        `SELECT ${UNCHARGED_COLUMNS} FROM uncharged_violations ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY usage_date, id`,
        params,
      );
      return rows.map(toUnchargedViolation);
    },
  };

  const unchargedFines: Store["unchargedFines"] = {
    async insert(input) {
      const [res] = await rethrowUnique("userMonth", () =>
        db.query<ResultSetHeader>(
          `INSERT INTO uncharged_fines (user_id, month, note, marked_at, marked_by_type, marked_by_id) VALUES (?, ?, ?, ?, ?, ?)`,
          [input.userId, input.month, input.note, input.markedAt, input.markedBy.type, actorId(input.markedBy)],
        ),
      );
      return structuredClone({ id: res.insertId, ...input, cancelledAt: null, cancelledBy: null, cancelReason: null });
    },
    async findById(id) {
      const [rows] = await db.query<FineRow[]>(`SELECT ${FINE_COLUMNS} FROM uncharged_fines WHERE id = ?`, [id]);
      return rows[0] ? toUnchargedFine(rows[0]) : null;
    },
    async cancel(id, { at, by, reason }) {
      // 條件裡帶 cancelled_at IS NULL：同時取消兩次時，後到的一次影響 0 列
      const [res] = await db.query<ResultSetHeader>(
        `UPDATE uncharged_fines SET cancelled_at = ?, cancelled_by_type = ?, cancelled_by_id = ?, cancel_reason = ?
         WHERE id = ? AND cancelled_at IS NULL`,
        [at, by.type, actorId(by), reason, id],
      );
      return res.affectedRows === 0 ? null : unchargedFines.findById(id);
    },
    async list(filter = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.userId !== undefined) {
        where.push("user_id = ?");
        params.push(filter.userId);
      }
      if (filter.month !== undefined) {
        where.push("month = ?");
        params.push(filter.month);
      }
      if (filter.cancelled !== undefined) where.push(filter.cancelled ? "cancelled_at IS NOT NULL" : "cancelled_at IS NULL");
      const [rows] = await db.query<FineRow[]>(
        `SELECT ${FINE_COLUMNS} FROM uncharged_fines ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY month, id`,
        params,
      );
      return rows.map(toUnchargedFine);
    },
  };

  const auditLog: Store["auditLog"] = {
    async append(input) {
      const [res] = await db.query<ResultSetHeader>(
        `INSERT INTO audit_log (occurred_at, actor_type, actor_id, actor_role, channel, action, target_type, target_id, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.occurredAt,
          input.actor.type,
          actorId(input.actor),
          input.actorRole,
          input.channel,
          input.action,
          input.target.type,
          input.target.id,
          JSON.stringify(input.summary),
        ],
      );
      return structuredClone({ id: Number(res.insertId), ...input });
    },
    async list(filter = {}) {
      if (filter.reservationIds?.length === 0) return [];
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.since !== undefined) {
        where.push("occurred_at >= ?");
        params.push(filter.since);
      }
      if (filter.until !== undefined) {
        where.push("occurred_at < ?");
        params.push(filter.until);
      }
      if (filter.action !== undefined) {
        where.push("action = ?");
        params.push(filter.action);
      }
      if (filter.actorRole !== undefined) {
        where.push("actor_role = ?");
        params.push(filter.actorRole);
      }
      if (filter.channel !== undefined) {
        where.push("channel = ?");
        params.push(filter.channel);
      }
      if (filter.reservationIds !== undefined) {
        where.push("target_type = 'reservation' AND target_id IN (?)");
        params.push(filter.reservationIds);
      }
      // 內容摘要裡的 id 是 JSON 數字；JSON_VALUE 回傳字串，所以和字串比較
      if (filter.userId !== undefined) {
        where.push(
          `((actor_type = 'user' AND actor_id = ?) OR (target_type = 'user' AND target_id = ?)
            OR JSON_VALUE(summary, '$.userId') = ?)`,
        );
        params.push(filter.userId, filter.userId, String(filter.userId));
      }
      if (filter.liftId !== undefined) {
        where.push(
          `((target_type = 'lift' AND target_id = ?) OR JSON_VALUE(summary, '$.liftId') = ?
            OR JSON_VALUE(summary, '$.before.liftId') = ? OR JSON_VALUE(summary, '$.after.liftId') = ?)`,
        );
        const id = String(filter.liftId);
        params.push(filter.liftId, id, id, id);
      }
      if (filter.siteId !== undefined) {
        where.push(
          `((target_type = 'site' AND target_id = ?) OR JSON_VALUE(summary, '$.siteId') = ?
            OR JSON_VALUE(summary, '$.before.siteId') = ? OR JSON_VALUE(summary, '$.after.siteId') = ?)`,
        );
        const id = String(filter.siteId);
        params.push(filter.siteId, id, id, id);
      }
      let sql = `SELECT id, occurred_at, actor_type, actor_id, actor_role, channel, action, target_type, target_id, summary
         FROM audit_log${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY occurred_at DESC, id DESC`;
      if (filter.limit !== undefined) {
        sql += " LIMIT ?";
        params.push(filter.limit);
      }
      const [rows] = await db.query<AuditRow[]>(sql, params);
      return rows.map(toAuditEntry);
    },
  };

  const admins: Store["admins"] = {
    async insert(input) {
      const [res] = await rethrowUnique("username", () =>
        db.query<ResultSetHeader>("INSERT INTO admins (username, password_hash) VALUES (?, ?)", [
          input.username,
          input.passwordHash,
        ]),
      );
      return { id: res.insertId, ...input };
    },
    async findByUsername(username) {
      const [rows] = await db.query<AdminRow[]>(
        "SELECT id, username, password_hash FROM admins WHERE username = ?",
        [username],
      );
      return rows[0] ? toAdmin(rows[0]) : null;
    },
    async count() {
      const [rows] = await db.query<(RowDataPacket & { n: number })[]>("SELECT COUNT(*) AS n FROM admins");
      return Number(rows[0].n);
    },
  };

  return { transaction, sites, lifts, users, registrationDrafts, reservations, reservationNotifications, repairReports, unchargedViolations, unchargedFines, auditLog, admins };
}

/**
 * MariaDB 版儲存，正式與開發環境使用。
 * 交易遇到死結或鎖等待逾時時整個交易撤回後重試，最多 transactionRetries 次（見 withTransactionRetry）；
 * 測試設成 0 可以確認上鎖順序本身不會死結。
 */
export function createMariaDbStore(pool: Pool, { transactionRetries = TRANSACTION_RETRIES } = {}): Store {
  return withTransactionRetry(
    bind(
      pool,
      async (fn) => {
      const conn = await pool.getConnection();
      let broken = false;
      try {
        await conn.beginTransaction();
        // 交易內再呼叫 transaction 時，直接沿用同一個連線
        const tx: Store = bind(conn, (inner) => inner(tx), true);
        const result = await fn(tx);
        await conn.commit();
        return result;
      } catch (err) {
        try {
          await conn.rollback();
        } catch {
          // 撤回失敗時連線狀態不明，丟掉不放回連線池；丟出原本的錯誤，死結時才會重試
          broken = true;
        }
        throw err;
      } finally {
        if (broken) conn.destroy();
        else conn.release();
      }
      },
      false,
    ),
    transactionRetries,
  );
}
