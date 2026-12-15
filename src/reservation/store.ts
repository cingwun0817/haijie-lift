import type {
  Actor,
  ActorRole,
  AuditAction,
  AuditEntry,
  AuditFilter,
  AuditTarget,
  Channel,
  DateRange,
  Lift,
  LiftStatus,
  RegistrationDraft,
  RepairReport,
  RepairStatus,
  Reservation,
  ReservationFilter,
  Site,
  SiteStatus,
  User,
} from "./types";

export type NewSite = { name: string; status: SiteStatus };
export type SitePatch = Partial<Pick<Site, "name" | "status">>;

export type NewLift = { siteId: number; code: string; name: string; note: string; status: LiftStatus };
export type LiftPatch = Partial<Pick<Lift, "siteId" | "name" | "note" | "status">>;

/** 電話和工種沒有給時存成 null */
export type NewUser = Omit<User, "id" | "phone" | "trade"> & Partial<Pick<User, "phone" | "trade">>;
export type UserPatch = Partial<Pick<User, "name" | "note" | "status" | "role" | "phone" | "trade">>;

/** 備註沒有給時存成空字串 */
export type NewReservation = Omit<Reservation, "id" | "status" | "note" | "cancelledAt" | "cancelledBy"> &
  Partial<Pick<Reservation, "note">>;

export type NewRepairReport = Pick<RepairReport, "liftId" | "siteId" | "reporterId" | "description" | "createdAt">;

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
 * 違反的唯一性約束：廠區名稱（siteName）、同一廠區內的自走車編號（code）、LINE user ID、管理者帳號，
 * 以及有效預約的「同一台自走車同一天」（liftDate）和「同一位使用者同一天」（userDate）。
 */
export type UniqueField = "siteName" | "code" | "lineUserId" | "username" | "liftDate" | "userDate";

/** 違反唯一性約束（例如自走車編號重複）時，儲存實作丟出這個錯誤。 */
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
    /** 同一廠區內編號重複時丟出 UniqueViolationError("code") */
    insert(lift: NewLift): Promise<Lift>;
    /** 找不到時回傳 null；換廠區後和新廠區的編號重複時丟出 UniqueViolationError("code") */
    update(id: number, patch: LiftPatch): Promise<Lift | null>;
    findById(id: number): Promise<Lift | null>;
    /**
     * 在交易中讀取並鎖住這台自走車，直到交易結束；其他交易要鎖同一台時會等待。
     * 用來讓「改狀態並連帶取消預約」和「預約這台車」不會交錯。找不到時回傳 null。
     */
    lock(id: number): Promise<Lift | null>;
    /** 某個廠區內編號相同的自走車 */
    findByCode(siteId: number, code: string): Promise<Lift | null>;
    /** 依編號、再依 id 排序 */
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
     * 建立一筆有效預約。同一天已有同一台自走車的有效預約時丟出 UniqueViolationError("liftDate")；
     * 同一天已有同一位使用者的有效預約時丟出 UniqueViolationError("userDate")。
     */
    insert(reservation: NewReservation): Promise<Reservation>;
    /** 找不到時回傳 null；已取消的預約也找得到 */
    findById(id: number): Promise<Reservation | null>;
    /**
     * 在交易中讀取並鎖住這筆預約（含已取消的），直到交易結束；其他交易要鎖同一筆時會等待。
     * 用來讓「使用者取消」和「管理者改派、取消」同一筆預約不會交錯。找不到時回傳 null。
     */
    lock(id: number): Promise<Reservation | null>;
    /**
     * 把有效預約標示為已取消（軟刪除，紀錄保留）。
     * 回傳取消後的預約；找不到或已經取消時回傳 null，不做任何修改。
     */
    cancel(id: number, cancellation: { at: Date; by: Actor }): Promise<Reservation | null>;
    /**
     * 把有效預約改派到另一台自走車（同一天、同一位使用者），一併改成那台車所在的廠區。
     * 回傳改派後的預約；找不到或已經取消時回傳 null，不做任何修改。
     * 那天那台車已有別的有效預約時丟出 UniqueViolationError("liftDate")，不做任何修改。
     */
    reassign(id: number, to: { liftId: number; siteId: number }): Promise<Reservation | null>;
    /** 依條件（見 ReservationFilter）列出預約，包含已取消的；依日期、再依 id 排序 */
    list(filter?: ReservationFilter): Promise<Reservation[]>;
    /** from 到 to（含）之間的有效預約，依日期、再依 id 排序 */
    listActive(range: DateRange): Promise<Reservation[]>;
    /** 某位使用者 from（含）以後的有效預約，依日期、再依 id 排序 */
    listActiveForUser(userId: number, from: string): Promise<Reservation[]>;
    /**
     * 某台自走車 from（含）以後的有效預約，依日期、再依 id 排序。
     * 在交易中呼叫時鎖住這些預約直到交易結束，其他交易不能同時取消它們。
     */
    lockActiveForLift(liftId: number, from: string): Promise<Reservation[]>;
    /**
     * 某位使用者 from（含）以後的有效預約，依日期、再依 id 排序。
     * 在交易中呼叫時鎖住這些預約直到交易結束，其他交易不能同時取消它們。
     */
    lockActiveForUser(userId: number, from: string): Promise<Reservation[]>;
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
