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
  Reservation,
  ReservationStatus,
  Role,
  Trade,
  Site,
  SiteStatus,
  User,
  UserStatus,
} from "./types";

type Db = Pool | PoolConnection;

type SiteRow = RowDataPacket & { id: number; name: string; status: SiteStatus };
type LiftRow = RowDataPacket & { id: number; site_id: number; code: string; name: string; note: string; status: LiftStatus };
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
  date: string;
  lift_id: number;
  site_id: number;
  user_id: number;
  status: ReservationStatus;
  created_at: Date;
  created_by_type: Actor["type"];
  created_by_id: number;
  note: string;
  cancelled_at: Date | null;
  cancelled_by_type: Actor["type"] | null;
  cancelled_by_id: number | null;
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
const LIFT_COLUMNS = "id, site_id, code, name, note, status";
const USER_COLUMNS = "id, line_user_id, name, phone, trade, status, role, note, created_at";
// DATE 欄位以字串讀回，不經過 JavaScript 的 Date（會受時區影響）
const RESERVATION_COLUMNS =
  "id, DATE_FORMAT(date, '%Y-%m-%d') AS date, lift_id, site_id, user_id, status, created_at, created_by_type, created_by_id, note, " +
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
  return { id: r.id, siteId: r.site_id, code: r.code, name: r.name, note: r.note, status: r.status };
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

function toReservation(r: ReservationRow): Reservation {
  return {
    id: r.id,
    date: r.date,
    liftId: r.lift_id,
    siteId: r.site_id,
    userId: r.user_id,
    status: r.status,
    createdAt: r.created_at,
    createdBy: toActor(r.created_by_type, r.created_by_id),
    note: r.note,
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

/** field 是固定的約束，或依違反的索引名稱（在錯誤訊息裡）決定約束的函式 */
async function rethrowUnique<T>(field: UniqueField | ((message: string) => UniqueField), run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isDuplicateEntry(err)) {
      const message = String((err as { message?: string }).message ?? "");
      throw new UniqueViolationError(typeof field === "string" ? field : field(message));
    }
    throw err;
  }
}

/** LiftPatch 的鍵對應的資料表欄位；只有這些欄位能更新 */
const LIFT_PATCH_COLUMNS: Record<keyof LiftPatch, string> = {
  siteId: "site_id",
  name: "name",
  note: "note",
  status: "status",
};

function bind(db: Db, transaction: Store["transaction"]): Store {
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
      const [res] = await rethrowUnique("code", () =>
        db.query<ResultSetHeader>("INSERT INTO lifts (site_id, code, name, note, status) VALUES (?, ?, ?, ?, ?)", [
          input.siteId,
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
        await rethrowUnique("code", () =>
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
    async list() {
      const [rows] = await db.query<LiftRow[]>(`SELECT ${LIFT_COLUMNS} FROM lifts ORDER BY code, id`);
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

  const reservations: Store["reservations"] = {
    async insert(input) {
      const [res] = await rethrowUnique(
        (message) => (message.includes("uq_reservations_user_date") ? "userDate" : "liftDate"),
        () =>
          db.query<ResultSetHeader>(
            `INSERT INTO reservations (date, lift_id, site_id, user_id, status, created_at, created_by_type, created_by_id, note)
             VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
            [
              input.date,
              input.liftId,
              input.siteId,
              input.userId,
              input.createdAt,
              input.createdBy.type,
              actorId(input.createdBy),
              input.note ?? "",
            ],
          ),
      );
      return structuredClone({
        id: res.insertId,
        ...input,
        note: input.note ?? "",
        status: "active" as const,
        cancelledAt: null,
        cancelledBy: null,
      });
    },
    async findById(id) {
      const [rows] = await db.query<ReservationRow[]>(`SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE id = ?`, [id]);
      return rows[0] ? toReservation(rows[0]) : null;
    },
    async lock(id) {
      const [rows] = await db.query<ReservationRow[]>(`SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE id = ? FOR UPDATE`, [id]);
      return rows[0] ? toReservation(rows[0]) : null;
    },
    async cancel(id, { at, by }) {
      // 條件裡帶 status = 'active'：同時取消兩次時，後到的一次影響 0 列
      const [res] = await db.query<ResultSetHeader>(
        `UPDATE reservations SET status = 'cancelled', cancelled_at = ?, cancelled_by_type = ?, cancelled_by_id = ?
         WHERE id = ? AND status = 'active'`,
        [at, by.type, actorId(by), id],
      );
      return res.affectedRows === 0 ? null : reservations.findById(id);
    },
    async reassign(id, to) {
      // 條件裡帶 status = 'active'：已經取消的預約影響 0 列
      const [res] = await rethrowUnique("liftDate", () =>
        db.query<ResultSetHeader>("UPDATE reservations SET lift_id = ?, site_id = ? WHERE id = ? AND status = 'active'", [
          to.liftId,
          to.siteId,
          id,
        ]),
      );
      return res.affectedRows === 0 ? null : reservations.findById(id);
    },
    async list(filter = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.from !== undefined) {
        where.push("date >= ?");
        params.push(filter.from);
      }
      if (filter.to !== undefined) {
        where.push("date <= ?");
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
      let sql = `SELECT ${RESERVATION_COLUMNS} FROM reservations${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY date, id`;
      if (filter.limit !== undefined) {
        sql += " LIMIT ?";
        params.push(filter.limit);
      }
      const [rows] = await db.query<ReservationRow[]>(sql, params);
      return rows.map(toReservation);
    },
    async listActiveForUser(userId, from) {
      const [rows] = await db.query<ReservationRow[]>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
         WHERE status = 'active' AND user_id = ? AND date >= ? ORDER BY date, id`,
        [userId, from],
      );
      return rows.map(toReservation);
    },
    async lockActiveForLift(liftId, from) {
      const [rows] = await db.query<ReservationRow[]>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
         WHERE status = 'active' AND lift_id = ? AND date >= ? ORDER BY date, id FOR UPDATE`,
        [liftId, from],
      );
      return rows.map(toReservation);
    },
    async lockActiveForUser(userId, from) {
      const [rows] = await db.query<ReservationRow[]>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
         WHERE status = 'active' AND user_id = ? AND date >= ? ORDER BY date, id FOR UPDATE`,
        [userId, from],
      );
      return rows.map(toReservation);
    },
    async listActive({ from, to }) {
      const [rows] = await db.query<ReservationRow[]>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
         WHERE status = 'active' AND date BETWEEN ? AND ? ORDER BY date, id`,
        [from, to],
      );
      return rows.map(toReservation);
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

  return { transaction, sites, lifts, users, registrationDrafts, reservations, repairReports, auditLog, admins };
}

/**
 * MariaDB 版儲存，正式與開發環境使用。
 * 交易遇到死結或鎖等待逾時時整個交易撤回後重試，最多 transactionRetries 次（見 withTransactionRetry）；
 * 測試設成 0 可以確認上鎖順序本身不會死結。
 */
export function createMariaDbStore(pool: Pool, { transactionRetries = TRANSACTION_RETRIES } = {}): Store {
  return withTransactionRetry(
    bind(pool, async (fn) => {
      const conn = await pool.getConnection();
      let broken = false;
      try {
        await conn.beginTransaction();
        // 交易內再呼叫 transaction 時，直接沿用同一個連線
        const tx: Store = bind(conn, (inner) => inner(tx));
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
    }),
    transactionRetries,
  );
}
