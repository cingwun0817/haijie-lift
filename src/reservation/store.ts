import type {
  Actor,
  ActorRole,
  AuditAction,
  AuditEntry,
  AuditFilter,
  AuditTarget,
  Channel,
  DateRange,
  DayCancelReason,
  Lift,
  LiftStatus,
  RegistrationDraft,
  RepairReport,
  RepairStatus,
  Reservation,
  ReservationDay,
  ReservationFilter,
  ReservationNotification,
  Site,
  SiteStatus,
  UnchargedFine,
  UnchargedViolation,
  User,
} from "./types";

export type NewSite = { name: string; status: SiteStatus };
export type SitePatch = Partial<Pick<Site, "name" | "status">>;

export type NewLift = { siteId: number; serialNumber: string; code: string | null; name: string; note: string; status: LiftStatus };
/** code 給 null 時清空車號（進場檢查中）；undefined 的欄位維持原樣 */
export type LiftPatch = Partial<Pick<Lift, "siteId" | "serialNumber" | "code" | "name" | "note" | "status">>;

/** 電話和工種沒有給時存成 null */
export type NewUser = Omit<User, "id" | "phone" | "trade"> & Partial<Pick<User, "phone" | "trade">>;
export type UserPatch = Partial<Pick<User, "name" | "note" | "status" | "role" | "phone" | "trade">>;

/** 新的預約：備註沒有給時存成空字串；startDate 到 endDate（含）的每一天都是有效的 */
export type NewReservation = Pick<
  Reservation,
  "startDate" | "endDate" | "liftId" | "siteId" | "liftCode" | "liftSerialNumber" | "userId" | "createdAt" | "createdBy"
> &
  Partial<Pick<Reservation, "note">>;

/** 預約（或改派、拆段出去的那段）記下的自走車：哪台車、當時的廠區、車號和出廠序號 */
export type ReservationLift = Pick<Reservation, "liftId" | "siteId" | "liftCode" | "liftSerialNumber">;

export type NewReservationNotification = Omit<ReservationNotification, "id">;

export type NewRepairReport = Pick<RepairReport, "liftId" | "siteId" | "reporterId" | "description" | "createdAt">;

export type NewUnchargedViolation = Pick<
  UnchargedViolation,
  "liftId" | "siteId" | "liftCode" | "usageDate" | "userId" | "reporterId" | "reportedAt"
>;

/**
 * 未充電違規的篩選條件；沒有給的條件不篩選。
 * - from／to：使用日的範圍（含頭尾）。
 * - revoked：true 只列已撤銷的，false 只列未撤銷的。
 */
export type UnchargedViolationFilter = { liftId?: number; userId?: number; from?: string; to?: string; revoked?: boolean };

export type NewUnchargedFine = Pick<UnchargedFine, "userId" | "month" | "note" | "markedAt" | "markedBy">;

/**
 * 罰款收訖的篩選條件；沒有給的條件不篩選。
 * - month：YYYY-MM。
 * - cancelled：true 只列已取消的，false 只列有效的。
 */
export type UnchargedFineFilter = { userId?: number; month?: string; cancelled?: boolean };

export type RepairFilter = { status?: RepairStatus; siteId?: number };

export type NewAuditEntry = {
  occurredAt: Date;
  actor: Actor;
  actorRole: ActorRole;
  channel: Channel;
  action: AuditAction;
  target: AuditTarget;
  summary: Record<string, unknown>;
};

export type Admin = { id: number; username: string; passwordHash: string };

/**
 * 違反的唯一性約束：廠區名稱（siteName）、同一廠區內的車號（code）、LINE user ID、管理者帳號，
 * 以及有效預約日的「同一台自走車同一天」（liftDate）。同一位使用者同一天可以有多台車的預約（ADR-0003）。
 * 未撤銷的未充電違規的「同一台自走車同一個使用日」（liftUsageDate）。
 */
export type UniqueField = "siteName" | "code" | "serialNumber" | "lineUserId" | "username" | "liftDate" | "liftUsageDate" | "userMonth";

/** 違反唯一性約束（例如車號重複）時，儲存實作丟出這個錯誤。 */
export class UniqueViolationError extends Error {
  constructor(public readonly field: UniqueField) {
    super(`unique violation: ${field}`);
    this.name = "UniqueViolationError";
  }
}

/**
 * 預約規則模組的儲存介面。兩個實作：MariaDB 版與記憶體版，
 * 兩者必須通過同一組儲存測試（store.contract.ts）。
 */
export interface Store {
  /** 在同一個交易中執行；fn 丟出錯誤時，fn 內的寫入全部撤回。 */
  transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T>;

  sites: {
    /** 名稱重複時丟出 UniqueViolationError("siteName") */
    insert(site: NewSite): Promise<Site>;
    /** 找不到時回傳 null；名稱重複時丟出 UniqueViolationError("siteName") */
    update(id: number, patch: SitePatch): Promise<Site | null>;
    findById(id: number): Promise<Site | null>;
    /**
     * 在交易中讀取並鎖住這個廠區，直到交易結束；其他交易要鎖同一個廠區時會等待。
     * 用來讓「停用廠區」和「把車放進這個廠區」（新增、換廠區）不會交錯。找不到時回傳 null。
     */
    lock(id: number): Promise<Site | null>;
    findByName(name: string): Promise<Site | null>;
    /** 依名稱排序 */
    list(): Promise<Site[]>;
  };

  lifts: {
    /**
     * 同一廠區內車號重複時丟出 UniqueViolationError("code")（沒有車號的車不互相衝突）；
     * 同一廠區內未除役的車出廠序號重複時丟出 UniqueViolationError("serialNumber")（別的廠區、已除役的車不算）
     */
    insert(lift: NewLift): Promise<Lift>;
    /** 找不到時回傳 null；車號、出廠序號重複時同 insert（換廠區、改序號都會檢查） */
    update(id: number, patch: LiftPatch): Promise<Lift | null>;
    findById(id: number): Promise<Lift | null>;
    /**
     * 在交易中讀取並鎖住這台自走車，直到交易結束；其他交易要鎖同一台時會等待。
     * 用來讓「改狀態並連帶取消預約」和「預約這台車」不會交錯。找不到時回傳 null。
     */
    lock(id: number): Promise<Lift | null>;
    /** 某個廠區內車號相同的自走車 */
    findByCode(siteId: number, code: string): Promise<Lift | null>;
    /** 出廠序號相同的所有自走車（包括已除役的；區分大小寫），依 id 排序 */
    listBySerialNumber(serialNumber: string): Promise<Lift[]>;
    /** 依 id 排序；畫面要的順序（廠區、出廠序號）由規則模組排 */
    list(): Promise<Lift[]>;
  };

  users: {
    /** LINE user ID 重複時丟出 UniqueViolationError("lineUserId") */
    insert(user: NewUser): Promise<User>;
    /** 找不到時回傳 null */
    update(id: number, patch: UserPatch): Promise<User | null>;
    findById(id: number): Promise<User | null>;
    /**
     * 在交易中讀取並鎖住這位使用者，直到交易結束；其他交易要鎖同一位時會等待。
     * 用來讓「停用並連帶取消預約」和「這位使用者預約」不會交錯。找不到時回傳 null。
     */
    lock(id: number): Promise<User | null>;
    /** 區分大小寫 */
    findByLineUserId(lineUserId: string): Promise<User | null>;
    /** 依 id 排序 */
    list(): Promise<User[]>;
  };

  registrationDrafts: {
    /** 沒有這個 LINE user ID 的草稿時新增，有時整份覆寫 */
    save(draft: RegistrationDraft): Promise<RegistrationDraft>;
    /** 區分大小寫；找不到時回傳 null */
    findByLineUserId(lineUserId: string): Promise<RegistrationDraft | null>;
    /** 沒有草稿時不做任何事 */
    delete(lineUserId: string): Promise<void>;
  };

  reservations: {
    /**
     * 建立一筆有效預約，連同 startDate 到 endDate（含）的每一天，在同一個交易裡寫入（交易外呼叫時也是整筆成立或不成立）。
     * 任何一天已有同一台自走車的有效預約日時丟出 UniqueViolationError("liftDate")，什麼都沒有寫入。
     * 同一位使用者同一天已有別台車的預約不影響。
     */
    insert(reservation: NewReservation): Promise<Reservation>;
    /** 找不到時回傳 null；已取消的預約也找得到 */
    findById(id: number): Promise<Reservation | null>;
    /**
     * 在交易中讀取並鎖住這筆預約和它的每一天（含已取消的），直到交易結束；其他交易要鎖同一筆時會等待。
     * 用來讓使用者取消、提早結束和管理者改派、取消同一筆預約不會交錯。找不到時回傳 null。
     */
    lock(id: number): Promise<Reservation | null>;
    /** 這筆預約的每一天（含已取消的），依日期排序；找不到時是空陣列 */
    days(id: number): Promise<ReservationDay[]>;
    /**
     * 把這筆預約在 range（含頭尾）裡的有效日子標示為已取消（軟刪除，紀錄保留），記下原因、時間和操作者。
     * 回傳這次被取消的日子（依日期排序）；沒有符合的日子時回傳空陣列，不做任何修改。
     */
    cancelDays(id: number, range: DateRange, cancellation: { at: Date; by: Actor; reason: DayCancelReason }): Promise<ReservationDay[]>;
    /**
     * 拆段：把這筆預約在 range（含頭尾）裡的日子搬到一筆新的預約（同一位使用者、沿用備註，splitFromId 是原本這筆），
     * 新預約和搬過去的日子改成 to 的自走車和廠區，新預約記下 to 的車號和出廠序號（和原本相同時就是只拆段、不改派）；
     * 原本這筆的開始日、結束日縮成剩下的日子。回傳新的預約；找不到這筆或 range 裡沒有日子時回傳 null，不做任何修改。
     * 那幾天 to 的自走車已有別的有效預約日時丟出 UniqueViolationError("liftDate")，不做任何修改。
     */
    split(
      id: number,
      range: DateRange,
      to: ReservationLift,
      meta: { createdAt: Date; createdBy: Actor },
    ): Promise<Reservation | null>;
    /**
     * 整筆改派：把預約和它的每一天改成另一台自走車和那台車所在的廠區，預約改記那台車的車號和出廠序號，其他欄位不變。
     * 回傳改派後的預約；找不到或已經取消時回傳 null，不做任何修改。
     * 任何一天那台車已有別的有效預約日時丟出 UniqueViolationError("liftDate")，不做任何修改。
     */
    reassign(id: number, to: ReservationLift): Promise<Reservation | null>;
    /** 依條件（見 ReservationFilter）列出預約，包含已取消的；依建立時間由新到舊、再依 id 由大到小排序 */
    list(filter?: ReservationFilter): Promise<Reservation[]>;
    /**
     * 這些預約和它們一路往上的拆段來源（splitFromId），每筆只列一次，依 id 排序；找不到的不在結果裡。
     * 不管有幾筆、拆過幾層，都是一次查詢
     */
    splitSources(ids: readonly number[]): Promise<Pick<Reservation, "id" | "splitFromId">[]>;
    /** from 到 to（含）之間的有效預約日，依日期、再依自走車 id 排序 */
    listActiveDays(range: DateRange): Promise<ReservationDay[]>;
    /** 某位使用者在 from（含）以後還有有效日子的預約，依開始日、再依 id 排序 */
    listActiveForUser(userId: number, from: string): Promise<Reservation[]>;
    /**
     * 某台自走車 from（含）以後的有效預約日，依日期排序。
     * 在交易中呼叫時鎖住這些日子直到交易結束，其他交易不能同時取消它們。
     */
    lockActiveDaysForLift(liftId: number, from: string): Promise<ReservationDay[]>;
    /**
     * 某位使用者 from（含）以後的有效預約日，依日期排序。
     * 在交易中呼叫時鎖住這些日子直到交易結束，其他交易不能同時取消它們。
     */
    lockActiveDaysForUser(userId: number, from: string): Promise<ReservationDay[]>;
  };

  /** 預約的 LINE 通知發送紀錄：只能新增和查詢 */
  reservationNotifications: {
    /** 依順序新增幾筆紀錄，全部成立或全部不成立；空陣列時不做任何事 */
    insert(notifications: readonly NewReservationNotification[]): Promise<void>;
    /** 這些預約各自最近一次（id 最大）的紀錄，依預約 id 排序；沒有紀錄的預約不在結果裡。一次查詢取得 */
    latest(reservationIds: readonly number[]): Promise<ReservationNotification[]>;
  };

  repairReports: {
    /** 建立一筆待處理的報修 */
    insert(report: NewRepairReport): Promise<RepairReport>;
    /** 找不到時回傳 null */
    findById(id: number): Promise<RepairReport | null>;
    /**
     * 把待處理的報修標記為已處理，記下處理說明、時間和操作者。
     * 回傳處理後的報修；找不到或已經處理過時回傳 null，不做任何修改。
     */
    resolve(id: number, resolution: { at: Date; by: Actor; resolution: string }): Promise<RepairReport | null>;
    /** 依狀態、報修當時的廠區篩選；依報修時間由新到舊，同時間依 id 由大到小 */
    list(filter?: RepairFilter): Promise<RepairReport[]>;
  };

  unchargedViolations: {
    /**
     * 記一筆未充電違規（未撤銷）。同一台自走車、同一個使用日已有未撤銷的違規時丟出 UniqueViolationError("liftUsageDate")，
     * 什麼都沒有寫入；兩個交易同時新增時也只有一筆成立
     */
    insert(violation: NewUnchargedViolation): Promise<UnchargedViolation>;
    /** 找不到時回傳 null */
    findById(id: number): Promise<UnchargedViolation | null>;
    /** 依條件（見 UnchargedViolationFilter）列出；依使用日、再依 id 排序 */
    list(filter?: UnchargedViolationFilter): Promise<UnchargedViolation[]>;
    /**
     * 撤銷一筆未撤銷的違規，記下撤銷的時間、人和原因；撤銷後同一台車、同一個使用日可以再新增一筆。
     * 回傳撤銷後的違規；找不到或已經撤銷過時回傳 null，不做任何修改（同時撤銷兩次時只有一次成功）
     */
    revoke(id: number, revocation: { at: Date; by: Actor; reason: string }): Promise<UnchargedViolation | null>;
  };

  unchargedFines: {
    /**
     * 標記一筆罰款收訖（有效）。同一位使用者同一個月已有有效的標記時丟出 UniqueViolationError("userMonth")，
     * 什麼都沒有寫入；兩個交易同時新增時也只有一筆成立
     */
    insert(fine: NewUnchargedFine): Promise<UnchargedFine>;
    /** 找不到時回傳 null */
    findById(id: number): Promise<UnchargedFine | null>;
    /** 依條件（見 UnchargedFineFilter）列出；依月份、再依 id 排序 */
    list(filter?: UnchargedFineFilter): Promise<UnchargedFine[]>;
    /**
     * 取消一筆有效的標記，記下取消的時間、人和原因；取消後同一位使用者同一個月可以再標記一筆。
     * 回傳取消後的標記；找不到或已經取消過時回傳 null，不做任何修改（同時取消兩次時只有一次成功）
     */
    cancel(id: number, cancellation: { at: Date; by: Actor; reason: string }): Promise<UnchargedFine | null>;
  };

  /** 操作紀錄只能新增和查詢，沒有修改或刪除的方法 */
  auditLog: {
    append(entry: NewAuditEntry): Promise<AuditEntry>;
    /** 依篩選條件（見 AuditFilter）查詢；依發生時間由新到舊，同時間依 id 由大到小 */
    list(filter?: AuditFilter): Promise<AuditEntry[]>;
  };

  admins: {
    /** 帳號重複時丟出 UniqueViolationError("username") */
    insert(admin: { username: string; passwordHash: string }): Promise<Admin>;
    findByUsername(username: string): Promise<Admin | null>;
    count(): Promise<number>;
  };
}
