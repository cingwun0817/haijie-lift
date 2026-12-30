// 預約規則模組的領域型別。名詞以 GLOSSARY.md 為準。

/**
 * 執行指令的操作者：某位使用者，或系統管理員。
 * type "admin" 是系統管理員（env 帳號密碼登入、不綁 LINE 的唯一帳號，見 ADR-0001），
 * 不是角色為管理者的使用者；管理者和最高管理者都是 type "user"，權限看他身上的角色。
 */
export type Actor =
  | { type: "admin"; adminId: number }
  | { type: "user"; userId: number };

/** 操作管道：LINE 官方帳號的聊天室，或平台（網頁）。 */
export type Channel = "chat" | "platform";

/**
 * 每個指令都帶上操作者、操作管道與「現在時間」（由外部傳入，模組內不讀系統時鐘）。
 * channel 省略時：系統管理員視為平台，使用者視為聊天室（聊天室一律套用使用者規則，不會因為漏帶而拿到管理權限）。
 */
export type CommandContext = {
  actor: Actor;
  now: Date;
  channel?: Channel;
};

/** 使用者的角色：使用者、管理者、最高管理者。新加入的人預設是使用者。 */
export type Role = "user" | "manager" | "super_manager";

export const ROLES: readonly Role[] = ["user", "manager", "super_manager"];

/** 操作紀錄裡「當時的角色」：使用者的角色，或系統管理員 */
export type ActorRole = Role | "system_admin";

export const ACTOR_ROLE_LABEL: Record<ActorRole, string> = {
  user: "使用者",
  manager: "管理者",
  super_manager: "最高管理者",
  system_admin: "系統管理員",
};

export const CHANNEL_LABEL: Record<Channel, string> = { chat: "聊天室", platform: "平台" };

/** 自走車狀態：可預約、維修中、已除役。 */
export type LiftStatus = "available" | "maintenance" | "retired";

/** 自走車狀態的名稱；規則的錯誤訊息、LINE 卡片和後台共用 */
export const LIFT_STATUS_LABEL: Record<LiftStatus, string> = {
  available: "可預約",
  maintenance: "維修中",
  retired: "已除役",
};

/** 日期範圍（台灣時間的 YYYY-MM-DD，含頭尾） */
export type DateRange = { from: string; to: string };

/** 廠區狀態：使用中、已停用。廠區不能刪除，只能停用。 */
export type SiteStatus = "active" | "disabled";

export const SITE_STATUS_LABEL: Record<SiteStatus, string> = {
  active: "使用中",
  disabled: "已停用",
};

/** 廠區名稱的長度上限（以字元計） */
export const SITE_NAME_MAX_LENGTH = 20;

/** 每個廠區未除役的自走車上限：LINE 車況卡片用一張泡泡列出全部的車，超過會超出訊息大小上限 */
export const SITE_LIFT_LIMIT = 30;

/** 廠區：自走車所在的工地或廠房。名稱唯一。 */
export type Site = {
  id: number;
  name: string;
  status: SiteStatus;
};

/** 沒有車號的自走車（進場檢查中）在畫面上代替車號顯示的文字，也是它的顯示狀態 */
export const LIFT_PENDING_CHECK_LABEL = "進場檢查中";

/**
 * 畫面上顯示的自走車狀態：儲存的狀態再加上「進場檢查中」（沒有車號、狀態是可預約）。
 * 進場檢查中不另外儲存，由有沒有車號判斷；優先順序是已除役、維修中、進場檢查中、可預約
 */
export type LiftDisplayStatus = LiftStatus | "pending_check";

export const LIFT_DISPLAY_STATUS_LABEL: Record<LiftDisplayStatus, string> = {
  ...LIFT_STATUS_LABEL,
  pending_check: LIFT_PENDING_CHECK_LABEL,
};

/** 車號；進場檢查中（沒有車號）時顯示「進場檢查中」 */
export function liftCodeLabel(code: string | null): string {
  return code ?? LIFT_PENDING_CHECK_LABEL;
}

/** 依車號排序；沒有車號（進場檢查中）的排在最後 */
export function compareLiftCode(a: string | null, b: string | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 畫面上一律以「廠區＋車號」稱呼一台自走車，例如「北廠 A-01」；沒有車號時是「北廠 進場檢查中」 */
export function liftLabel(siteName: string, code: string | null): string {
  const shown = liftCodeLabel(code);
  return siteName ? `${siteName} ${shown}` : shown;
}

/** 聊天室、使用者網頁和平台以「廠區＋出廠序號」稱呼一台自走車，例如「北部廠區 19827」；出廠序號用車子現在的。找不到廠區時只寫出廠序號 */
export function liftSerialLabel(siteName: string, serialNumber: string): string {
  return siteName ? `${siteName} ${serialNumber}` : serialNumber;
}

const NATURAL_ORDER = new Intl.Collator("zh-Hant", { numeric: true });

/** 自然排序：數字部分照數值比（2 在 10 前面，A2 在 A10 前面）；出廠序號、車號共用 */
export function compareNatural(a: string, b: string): number {
  return NATURAL_ORDER.compare(a, b);
}

/** 出廠序號、車號的長度上限（以字元計） */
export const LIFT_NUMBER_MAX_LENGTH = 64;

/** 自走車 */
export type Lift = {
  id: number;
  /** 所屬廠區 */
  siteId: number;
  /** 出廠序號：寫在車身上的編號，不同的車可能重複，不用來辨認車子；只有最高管理者能修正 */
  serialNumber: string;
  /**
   * 車號：廠區進場檢查完給的編號，在同一廠區內唯一，格式不寫死；換廠區時清空。
   * 沒有車號（null）的車就是「進場檢查中」：不能被預約，也不能被改派過去
   */
  code: string | null;
  /** 名稱或描述 */
  name: string;
  note: string;
  status: LiftStatus;
};

/** 使用者狀態：待啟用、已啟用、已停用。 */
export type UserStatus = "pending" | "active" | "disabled";

/** 名字的長度上限（以字元計，表情符號算一個字） */
export const USER_NAME_MAX_LENGTH = 50;

/** 工種：使用者的工作類別，固定五種。工種跟著使用者，不跟著預約。 */
export type Trade = "partition" | "square_tube" | "grouting" | "putty" | "public_works";

/** 工種的顯示順序；LINE 的按鈕和後台的選單都依這個順序 */
export const TRADES: readonly Trade[] = ["partition", "square_tube", "grouting", "putty", "public_works"];

export const TRADE_LABEL: Record<Trade, string> = {
  partition: "隔間組裝",
  square_tube: "方管",
  grouting: "灌漿",
  putty: "批土",
  public_works: "工務",
};

export function isTrade(value: unknown): value is Trade {
  return typeof value === "string" && (TRADES as readonly string[]).includes(value);
}

/** 使用者：透過 LINE 官方帳號預約的人，與 LINE user ID 一對一綁定。 */
export type User = {
  id: number;
  /** LINE user ID，唯一；建立後不能修改 */
  lineUserId: string;
  name: string;
  /**
   * 電話（已去掉空白和連字號）與工種。首次加入時必填；
   * 這兩個欄位出現之前就加入的使用者是 null，點選單時會被引導補填。
   */
  phone: string | null;
  trade: Trade | null;
  status: UserStatus;
  /** 角色；只有最高管理者（和系統管理員）能調整 */
  role: Role;
  note: string;
  createdAt: Date;
};

/**
 * 首次加入時還沒填完的資料：依序收集名字 → 電話 → 工種，
 * 三項都填完才建立使用者（待啟用），這份草稿隨即刪除。
 */
export type RegistrationDraft = {
  lineUserId: string;
  name: string;
  /** 還沒填電話時是 null */
  phone: string | null;
  updatedAt: Date;
};

/** 使用者停用的結果：停用後的使用者，以及因此被取消的預約和日子（今天起；依開始日排序） */
export type UserDisableOutcome = { user: User; cancelled: { reservation: Reservation; days: DateRange }[] };

/**
 * 每位使用者的預約天數，只計算有效的日子（取消和提早結束釋出的日子不算）；每台車各自算，同一天預約 3 台算 3 天。
 * thisMonth 是日期落在台灣時間本月（1 日到月底，含之後的日期）的天數；total 是全部的天數。
 */
export type ReservationDayCount = { thisMonth: number; total: number };

/** 預約日的狀態：有效、已取消（取消採軟刪除，紀錄保留）。 */
export type ReservationStatus = "active" | "cancelled";

/** 一筆預約最長幾天（開始日和結束日都算） */
export const RESERVATION_MAX_DAYS = 14;

/**
 * 某一天被取消的原因：使用者取消、管理者取消、提早結束、自走車設成維修中、自走車除役、使用者被停用、自走車換廠區。
 */
export type DayCancelReason =
  | "user_cancelled"
  | "manager_cancelled"
  | "ended_early"
  | "maintenance"
  | "retired"
  | "user_disabled"
  | "lift_moved";

export const DAY_CANCEL_REASONS: readonly DayCancelReason[] = [
  "user_cancelled",
  "manager_cancelled",
  "ended_early",
  "maintenance",
  "retired",
  "user_disabled",
  "lift_moved",
];

export const DAY_CANCEL_REASON_LABEL: Record<DayCancelReason, string> = {
  user_cancelled: "使用者取消",
  manager_cancelled: "管理者取消",
  ended_early: "提早結束",
  maintenance: "自走車設成維修中",
  retired: "自走車除役",
  user_disabled: "使用者被停用",
  lift_moved: "自走車換廠區",
};

/**
 * 預約日：一筆預約裡的某一天（ADR-0002）。「一台車一天只屬於一個人」由有效的預約日把關：
 * 同一天的有效預約日中，一台自走車只能出現一次；一位使用者可以出現多次（多台車，ADR-0003）。
 */
export type ReservationDay = {
  reservationId: number;
  /** 台灣時間的日期（YYYY-MM-DD） */
  date: string;
  liftId: number;
  /** 這一天記下的廠區（預約或改派當時自走車所在的廠區） */
  siteId: number;
  userId: number;
  status: ReservationStatus;
  /** 取消的原因、時間和操作者；有效的日子是 null */
  cancelReason: DayCancelReason | null;
  cancelledAt: Date | null;
  cancelledBy: Actor | null;
};

/**
 * 預約：某位使用者對某台自走車、一段連續日期的使用登記，本身即是使用紀錄（ADR-0002）。
 * startDate～endDate 是這筆預約的每一天（含已取消、已提早結束釋出的日子）；
 * 有效的日子永遠是連續的一段（activeRange）。
 */
export type Reservation = {
  id: number;
  /** 台灣時間的日期（YYYY-MM-DD），含頭尾 */
  startDate: string;
  endDate: string;
  liftId: number;
  /** 預約當時自走車所在的廠區；之後車子換廠區也不會改變。改派到別的廠區時，改派出去的那段記成新廠區 */
  siteId: number;
  /** 預約（或改派）當時的車號和出廠序號；之後車子換廠區、換車號也不會改變 */
  liftCode: string;
  liftSerialNumber: string;
  userId: number;
  /** 有效（還有任何一天有效）或已取消（每一天都取消了） */
  status: ReservationStatus;
  /** 有效的日子；全部取消時是 null */
  activeRange: DateRange | null;
  /** 有效的天數 */
  activeDays: number;
  /** 使用者提早結束過（有日子因提早結束而釋出） */
  endedEarly: boolean;
  createdAt: Date;
  /** 建立預約的操作者：使用者本人，或替他補登的管理者；拆段出來的預約是拆段的管理者 */
  createdBy: Actor;
  /** 選填的備註；沒有填時是空字串。拆段時沿用原本的備註 */
  note: string;
  /** 從哪一筆預約拆出來；不是拆出來的是 null */
  splitFromId: number | null;
  /** 每一天都取消時，最後一次取消的時間和操作者；還有有效的日子時是 null */
  cancelledAt: Date | null;
  cancelledBy: Actor | null;
};

/**
 * 預約管理頁的篩選條件；沒有給的條件不篩選，給了多個條件時要全部符合。已取消的預約也包含在內。
 * - from／to：日期範圍（台灣時間的 YYYY-MM-DD，含頭尾）；預約的日期範圍和它有重疊就列出。
 * - siteId：預約當時的廠區。
 * - limit：最多回傳幾筆（依建立時間由新到舊、再依 id 由大到小排序，從最前面開始）。
 */
export type ReservationFilter = {
  from?: string;
  to?: string;
  liftId?: number;
  userId?: number;
  siteId?: number;
  limit?: number;
};

/** 預約的 LINE 通知是因為什麼發的：預約被取消、被改派，或管理者替他補登（GLOSSARY.md「LINE 通知」） */
export type ReservationNotificationEvent = "cancelled" | "reassigned" | "reserved";

/**
 * LINE 通知的結果：
 * - sent：已發送，LINE 收下了訊息；不代表預約人看過。
 * - failed：發送失敗；原因只寫在伺服器記錄。
 * - skipped_self：未發送（本人操作），只出現在 #190 以前的舊紀錄：當時管理者處理自己的預約不發送。新的操作不再寫入。
 */
export type ReservationNotificationResult = "sent" | "failed" | "skipped_self";

/** LINE 通知的發送紀錄：每次通知、每一筆受影響的預約各一筆，只新增、不修改；「最近一次」是同一筆預約裡 id 最大的 */
export type ReservationNotification = {
  id: number;
  reservationId: number;
  event: ReservationNotificationEvent;
  result: ReservationNotificationResult;
  occurredAt: Date;
};

/** 一則通知要記在哪幾筆預約、是取消、改派還是補登；單純被拆出來、日子和車都沒變的那段不算受影響 */
export type NotificationRecordTarget = { event: ReservationNotificationEvent; reservationIds: number[] };

/** 一次改派：什麼時候、誰、改派哪幾天、從哪台車到哪台車（改派當時的廠區＋車號，稱呼和操作紀錄一致） */
export type Reassignment = {
  /** 操作紀錄的 id，也是先後順序 */
  id: number;
  at: Date;
  /** 改派人目前的名字；系統管理員顯示「系統管理員」 */
  actorName: string;
  days: DateRange;
  fromLabel: string;
  toLabel: string;
};

/**
 * 一筆預約的改派經過，都由新到舊（GLOSSARY.md「改派」）：
 * - moved：換車，這筆預約現在的日子換過的車，包括拆段之前的；筆數就是改派次數。
 * - movedOut：改派出去，這筆預約的某幾天搬到新預約；不算進改派次數。
 */
export type ReassignmentHistory = { moved: Reassignment[]; movedOut: Reassignment[] };

/**
 * 一筆預約的來源；之後整段改派不會改變：
 * - created：使用者自己預約，或管理者補登。
 * - reassigned：只改派其中幾天時，新車上的新預約。
 * - split：處理（改派或取消）中間幾天而拆出來的後半段。
 */
export type ReservationOrigin = "created" | "reassigned" | "split";

/** 預約管理頁的一筆：預約、自走車、預約當時的廠區、預約人目前的名字，建立和取消的人，最近一次的 LINE 通知，以及來源和改派經過 */
export type ReservationListItem = {
  reservation: Reservation;
  lift: Lift;
  site: Site;
  userName: string;
  origin: ReservationOrigin;
  /** 建立預約的人目前的名字，拆段產生的預約是改派或拆出它的管理者；系統管理員顯示「系統管理員」 */
  createdByName: string;
  /** 取消預約的人目前的名字；有效預約是 null */
  cancelledByName: string | null;
  /** 最近一次的 LINE 通知；沒有紀錄時是 null */
  lastNotification: ReservationNotification | null;
  reassignments: ReassignmentHistory;
};

/** 預約備註的長度上限（以字元計） */
export const RESERVATION_NOTE_MAX_LENGTH = 200;

/** 查詢結果裡的預約，附上預約人目前的名字、電話和工種 */
export type ReservationView = Reservation & { userName: string; userPhone: string | null; userTrade: Trade | null };

/** 車況表上的預約：另外附上最近一次的 LINE 通知（沒有紀錄時是 null）和改派經過。只有管理者看得到車況表 */
export type BoardReservation = ReservationView & { lastNotification: ReservationNotification | null; reassignments: ReassignmentHistory };

/** 某台自走車在某一天的狀態：可預約、已被預約、維修中、進場檢查中（還沒有車號，不能預約） */
export type LiftDayState = "available" | "reserved" | "maintenance" | "pending_check";

/**
 * 「我的預約」的一筆：預約、預約的自走車、預約當時的廠區，以及現在還能不能由使用者自己取消
 */
export type MyReservation = {
  reservation: Reservation;
  lift: Lift;
  site: Site;
  /** 現在還能整段取消（開始前一天 23:59 以前） */
  cancellable: boolean;
  /** 現在可以提早結束（已經開始、今天不是最後一天） */
  endableEarly: boolean;
};

/** 「某段日期整段都可以預約的車」的一台：附上所在的廠區和待處理報修的件數（0 表示沒有） */
export type RangeAvailableLift = { lift: Lift; site: Site; openRepairs: number };

/** 某台自走車在某一天的車況；site 是車子目前所在的廠區 */
export type LiftDay = { lift: Lift; site: Site; state: LiftDayState; reservation: ReservationView | null };

/**
 * 車況表一格的狀態：某一天的車況，另外加上
 * - empty：不能補登的空格（過去的日子沒有預約，而且車子現在不能補登；或舊廠區、已除役的那一列沒有預約的日子）
 * - reserved_elsewhere：現在廠區那一列上，過去那一天的預約記在別的廠區
 */
export type BoardCellState = LiftDayState | "empty" | "reserved_elsewhere";

/** 車況表的一格；canReserve：可以補登，canManage：可以取消、改派當天的預約。畫面照著顯示，不自己判斷 */
export type BoardCell = {
  date: string;
  state: BoardCellState;
  canReserve: boolean;
  canManage: boolean;
  /** 列在這一格的預約；reserved_elsewhere 時是 null，預約在當時廠區的那一列 */
  reservation: BoardReservation | null;
  /** reserved_elsewhere 時是預約當時的廠區名稱，其他狀態是 null */
  elsewhereSiteName: string | null;
};

/**
 * 車況表的一列：一台車在一個廠區。
 * - current 是 true：未除役的車在現在的廠區，每台車都有一列。
 * - current 是 false：過去的日子有預約記在 site，但車子換了廠區、或已除役（lift.status 是 retired）；只列出記在那裡的預約。已除役的車每一列都是 false，整排只能看。
 */
export type BoardRow = {
  /** 車子目前的資料；這一列的廠區和車號看 site 和 code */
  lift: Lift;
  site: Site;
  /** 這一列要顯示的車號：現在的車號，舊廠區和已除役的列是預約當時的車號 */
  code: string | null;
  current: boolean;
  cells: BoardCell[];
};

/** 車況表：一台車在一個廠區 × 連續的日期；依廠區名稱、再依車號排序 */
export type Board = {
  dates: string[];
  /** 開始日最晚可以選到哪一天 */
  lastStart: string;
  /** 還能不能往後翻：這一段已經包含 lastStart 時不能 */
  hasNext: boolean;
  rows: BoardRow[];
};

/** 報修狀態：待處理、已處理。 */
export type RepairStatus = "open" | "resolved";

export const REPAIR_STATUSES: readonly RepairStatus[] = ["open", "resolved"];

export const REPAIR_STATUS_LABEL: Record<RepairStatus, string> = {
  open: "待處理",
  resolved: "已處理",
};

export function isRepairStatus(value: unknown): value is RepairStatus {
  return value === "open" || value === "resolved";
}

/** 故障描述和處理說明的長度上限（以字元計） */
export const REPAIR_TEXT_MAX_LENGTH = 500;

/**
 * 報修：已啟用的使用者對某台自走車提出的故障回報。
 * 報修不會改變自走車的狀態；要不要設成維修中，由管理者判斷。
 */
export type RepairReport = {
  id: number;
  liftId: number;
  /** 報修當時自走車所在的廠區 */
  siteId: number;
  /** 報修的使用者 */
  reporterId: number;
  /** 故障描述（必填） */
  description: string;
  status: RepairStatus;
  createdAt: Date;
  /** 處理說明（選填）；待處理時是空字串 */
  resolution: string;
  /** 標記為已處理的時間和操作者；待處理時是 null */
  resolvedAt: Date | null;
  resolvedBy: Actor | null;
};

/** 報修清單的一筆：附上自走車、報修當時的廠區、報修人和處理人目前的名字 */
export type RepairReportView = RepairReport & {
  lift: Lift;
  site: Site;
  reporterName: string;
  /** 處理人的名字；系統管理員顯示「系統管理員」；待處理時是 null */
  resolverName: string | null;
};

/** 未充電回報往回找使用日的天數（含回報日） */
export const UNCHARGED_LOOKBACK_DAYS = 14;

/**
 * 未充電違規：成立的未充電回報記在使用者身上的一筆紀錄（GLOSSARY.md「違規」），屬於使用日所在的月份。
 * 同一台車在同一個回報日（台灣時間）最多只成立一筆，不管記給誰；同一台車、同一個使用日也最多只有一筆。都不算已撤銷的。撤銷不能復原；撤銷的欄位在撤銷以前是 null。
 */
export type UnchargedViolation = {
  id: number;
  liftId: number;
  /** 回報當時自走車所在的廠區和車號 */
  siteId: number;
  liftCode: string;
  /** 使用日：回報日當天或之前、最近一個這台車有有效預約日的那一天（台灣時間的 YYYY-MM-DD） */
  usageDate: string;
  /** 被記違規的使用者：使用日那天預約這台車的人 */
  userId: number;
  /** 回報的人 */
  reporterId: number;
  reportedAt: Date;
  revokedAt: Date | null;
  revokedBy: Actor | null;
  /** 撤銷的原因；還沒撤銷時是 null */
  revokeReason: string | null;
};

/** 每人每個自然月的違規次數達到這個數字以上時標示出來、算進後台選單的未收訖人數（GLOSSARY.md「違規次數」） */
export const UNCHARGED_MONTHLY_LIMIT = 3;

/** 撤銷違規的原因的長度上限（以字元計） */
export const UNCHARGED_REVOKE_REASON_MAX_LENGTH = 200;

/** 違規的狀態：成立（算進次數）或已撤銷（不算） */
export type UnchargedViolationStatus = "active" | "revoked";

export const UNCHARGED_VIOLATION_STATUS_LABEL: Record<UnchargedViolationStatus, string> = { active: "成立", revoked: "已撤銷" };

/** 未充電違規列表的一筆：siteName 是回報當時所在廠區的名字，liftName 是車子目前的名字 */
export type UnchargedViolationView = UnchargedViolation & {
  status: UnchargedViolationStatus;
  siteName: string;
  liftName: string;
  serialNumber: string;
  userName: string;
  reporterName: string;
  /** 撤銷的人的名字；系統管理員顯示「系統管理員」；還沒撤銷時是 null */
  revokerName: string | null;
};

/**
 * 罰款收訖（GLOSSARY.md「罰款收訖」）：管理者記錄某位使用者某月（YYYY-MM，台灣時間的自然月）的未充電罰款已經收到，不記金額。
 * 每位使用者每月最多一筆有效（未取消）的標記；取消後可以重新標記。取消的欄位在取消以前是 null。
 */
export type UnchargedFine = {
  id: number;
  userId: number;
  month: string;
  /** 標記時填的備註；沒有填時是空字串 */
  note: string;
  markedAt: Date;
  markedBy: Actor;
  cancelledAt: Date | null;
  cancelledBy: Actor | null;
  /** 取消的原因；還沒取消時是 null */
  cancelReason: string | null;
};

/** 罰款收訖的備註、取消原因的長度上限（以字元計） */
export const UNCHARGED_FINE_TEXT_MAX_LENGTH = 200;

/** 某人某月有效的罰款收訖標記：標記的人（系統管理員顯示「系統管理員」）、時間和備註 */
export type UnchargedFineView = { id: number; markedAt: Date; markerName: string; note: string };

/**
 * 某人某月的違規次數（不算已撤銷的）；reachedLimit 是次數達 UNCHARGED_MONTHLY_LIMIT 以上。
 * fine 是那個月有效的罰款收訖標記，沒有時是 null；標記後違規被撤銷、次數不到 3 次時標記照樣保留
 */
export type UnchargedMonthCount = { userId: number; userName: string; count: number; reachedLimit: boolean; fine: UnchargedFineView | null };

/** 某月（YYYY-MM，台灣時間的自然月，依使用日歸屬）的違規列表和每人次數 */
export type UnchargedMonthReport = { month: string; violations: UnchargedViolationView[]; users: UnchargedMonthCount[] };

/**
 * 某位使用者某月（YYYY-MM，依使用日歸屬）的違規：只有未撤銷的；siteName 是回報當時所在廠區的名字，count 是筆數。
 * fineReceived 是那個月有沒有有效的罰款收訖標記
 */
export type UserUnchargedMonth = {
  month: string;
  count: number;
  violations: (UnchargedViolation & { siteName: string })[];
  fineReceived: boolean;
};

/** 某月（YYYY-MM）違規次數達 UNCHARGED_MONTHLY_LIMIT 以上、還沒標記罰款收訖的人數 */
export type OutstandingFineCount = { month: string; people: number };

/** 上個月和本月（台灣時間的自然月）各自達 3 次未收訖的人數；後台選單用 */
export type OutstandingFineCounts = { lastMonth: OutstandingFineCount; thisMonth: OutstandingFineCount };

export type AuditAction =
  | "site.created"
  | "site.updated"
  | "site.disabled"
  | "site.enabled"
  | "lift.created"
  | "lift.updated"
  | "lift.maintenance_started"
  | "lift.maintenance_ended"
  | "lift.retired"
  | "lift.moved"
  | "user.registered"
  | "user.activated"
  | "user.disabled"
  | "user.updated"
  | "user.role_changed"
  | "reservation.created"
  | "reservation.cancelled"
  | "reservation.reassigned"
  | "reservation.ended_early"
  | "repair.reported"
  | "repair.resolved"
  | "uncharged.reported"
  | "uncharged.revoked"
  | "uncharged.fine_received"
  | "uncharged.fine_cancelled"
  | "audit_log.exported";

/** 動作類型的名稱，也是篩選選單的顯示順序 */
export const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
  "reservation.created": "預約",
  "reservation.cancelled": "取消預約",
  "reservation.reassigned": "改派預約",
  "reservation.ended_early": "提早結束",
  "lift.created": "新增自走車",
  "lift.updated": "修改自走車",
  "lift.maintenance_started": "設定維修中",
  "lift.maintenance_ended": "解除維修中",
  "lift.retired": "除役",
  "lift.moved": "換廠區",
  "repair.reported": "報修",
  "repair.resolved": "處理報修",
  "uncharged.reported": "成立未充電違規",
  "uncharged.revoked": "撤銷未充電違規",
  "uncharged.fine_received": "標記罰款收訖",
  "uncharged.fine_cancelled": "取消罰款收訖",
  "user.registered": "加入",
  "user.activated": "啟用使用者",
  "user.disabled": "停用使用者",
  "user.updated": "修改使用者資料",
  "user.role_changed": "調整角色",
  "site.created": "新增廠區",
  "site.updated": "修改廠區",
  "site.disabled": "停用廠區",
  "site.enabled": "啟用廠區",
  "audit_log.exported": "匯出操作紀錄",
};

export const AUDIT_ACTIONS = Object.keys(AUDIT_ACTION_LABEL) as AuditAction[];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === "string" && Object.hasOwn(AUDIT_ACTION_LABEL, value);
}

export const ACTOR_ROLES = Object.keys(ACTOR_ROLE_LABEL) as ActorRole[];

export function isActorRole(value: unknown): value is ActorRole {
  return typeof value === "string" && Object.hasOwn(ACTOR_ROLE_LABEL, value);
}

export function isChannel(value: unknown): value is Channel {
  return value === "chat" || value === "platform";
}

export type AuditTarget =
  | { type: "site"; id: number }
  | { type: "lift"; id: number }
  | { type: "user"; id: number }
  | { type: "reservation"; id: number }
  | { type: "repair"; id: number }
  | { type: "uncharged_violation"; id: number }
  | { type: "uncharged_fine"; id: number }
  /** 匯出操作紀錄：對象是操作紀錄本身，沒有單一的一筆，id 固定是 0 */
  | { type: "audit_log"; id: 0 };

/** 操作紀錄：誰、以什麼角色、透過哪個管道、何時、對哪個目標、做了什麼。只能新增。 */
export type AuditEntry = {
  id: number;
  occurredAt: Date;
  actor: Actor;
  /** 操作當時的角色 */
  actorRole: ActorRole;
  channel: Channel;
  action: AuditAction;
  target: AuditTarget;
  /** 內容摘要，例如變更前後的欄位 */
  summary: Record<string, unknown>;
};

/**
 * 操作紀錄的篩選條件；沒有給的條件不篩選，給了多個條件時要全部符合。
 * - since／until：發生時間的範圍，since 含、until 不含。
 * - userId：和這位使用者有關的紀錄：他是操作者，或操作對象是他（他的帳號、他的預約）。
 * - liftId：和這台自走車有關的紀錄：對這台車的操作，以及這台車的預約和報修。
 * - siteId：和這個廠區有關的紀錄：對這個廠區的操作，以及這個廠區（預約或報修當時的廠區）的自走車、預約和報修；
 *   換廠區的紀錄同時屬於原本和新的廠區。使用者相關的動作不屬於任何廠區。
 * - reservationIds：操作對象是這些預約的紀錄；空陣列時沒有符合的紀錄。
 * - limit：最多回傳幾筆（從最新的開始）。
 */
export type AuditFilter = {
  since?: Date;
  until?: Date;
  userId?: number;
  liftId?: number;
  siteId?: number;
  action?: AuditAction;
  actorRole?: ActorRole;
  channel?: Channel;
  reservationIds?: readonly number[];
  limit?: number;
};

/**
 * 應推播給某位使用者的通知；真正送出由外層負責。
 * - user.activated：帳號被管理者啟用。
 * - reservation.cancelled_by_lift：預約的自走車被設成維修中、已除役或換廠區，預約因此被取消；
 *   同一位使用者在這台車上被取消的所有日期合成一則（依日期排序）。lift 是取消前的廠區和車號。
 * - reservation.cancelled_by_manager：管理者在平台上取消了他的預約（整段或其中幾天）；range 是被取消的日子。
 * - reservation.reserved_by_manager：管理者在平台上替他補登了一筆預約；range 是整段日期，lift 是這筆預約記下的廠區和車號，
 *   note 是備註（沒有時是空字串）。整段日期都已經過去、或管理者替自己補登時不產生（見 reserveNotificationDecision）。
 * - uncharged.recorded：有人回報他用過的自走車未充電，記了一筆未充電違規；當事人已停用時不產生。
 * - uncharged.revoked：他的一筆未充電違規被管理者撤銷；當事人已停用時不產生。
 * - reservation.reassigned：管理者在平台上把他的預約（整段或其中幾天）改派到另一台自走車，可以是別的廠區；
 *   range 是被改派的日子，from 是原本的車（原廠區），to 是新的車（新廠區）。
 * record 是送出後要替哪幾筆預約留下發送紀錄（見 NotificationRecordTarget）；沒有 record 的通知不留紀錄。
 */
export type NotifiedLift = Pick<Lift, "id" | "code" | "name"> & { siteName: string };

/** 自走車連帶取消預約的原因：設成維修中、除役、換廠區 */
export type LiftCancelCause = "maintenance" | "retired" | "moved";

export type Notification =
  | { userId: number; kind: "user.activated" }
  /** 未充電違規成立：usageDate 那天使用的 lift（回報當時的廠區和車號）未充電，monthCount 是使用日所在月份的違規次數（含這筆） */
  | { userId: number; kind: "uncharged.recorded"; usageDate: string; lift: NotifiedLift; monthCount: number }
  /** 未充電違規被撤銷：usageDate、lift 同 uncharged.recorded，reason 是撤銷的原因，monthCount 是撤銷後使用日所在月份（不一定是本月）的違規次數 */
  | { userId: number; kind: "uncharged.revoked"; usageDate: string; lift: NotifiedLift; reason: string; monthCount: number }
  | { userId: number; kind: "reservation.cancelled_by_manager"; range: DateRange; lift: NotifiedLift; record: NotificationRecordTarget }
  | { userId: number; kind: "reservation.reserved_by_manager"; range: DateRange; lift: NotifiedLift; note: string; record: NotificationRecordTarget }
  | { userId: number; kind: "reservation.reassigned"; range: DateRange; from: NotifiedLift; to: NotifiedLift; record: NotificationRecordTarget }
  | {
      userId: number;
      kind: "reservation.cancelled_by_lift";
      /** siteName 是取消前車子所在的廠區，訊息裡以「廠區＋車號」稱呼 */
      lift: NotifiedLift;
      cause: LiftCancelCause;
      dates: string[];
      record: NotificationRecordTarget;
    };

export type NotificationKind = Notification["kind"];

export type RuleErrorCode =
  | "site_name_taken"
  | "site_not_found"
  | "site_disabled"
  | "site_has_lifts"
  | "site_full"
  | "lift_code_taken"
  | "lift_serial_unconfirmed"
  | "lift_not_found"
  | "user_not_found"
  | "line_user_taken"
  | "user_already_active"
  | "user_already_disabled"
  | "user_not_active"
  | "lift_unavailable"
  | "lift_retired"
  | "lift_status_unchanged"
  | "date_out_of_range"
  | "lift_taken"
  | "reassign_same_lift"
  | "reservation_not_found"
  | "reservation_not_active"
  | "reservation_reassigned"
  | "cancel_deadline_passed"
  | "cannot_end_early"
  | "repair_not_found"
  | "repair_already_resolved"
  | "no_recent_usage"
  | "uncharged_reported_today"
  | "uncharged_already_reported"
  | "uncharged_changed"
  | "uncharged_not_found"
  | "uncharged_already_revoked"
  | "fine_below_limit"
  | "fine_already_received"
  | "fine_not_found"
  | "forbidden"
  | "invalid_input";

/** 出廠序號重複時，提示裡的一台車：廠區名稱和車號（null 是進場檢查中） */
export type SameSerialLift = { siteName: string; code: string | null };

export type RuleError = {
  code: RuleErrorCode;
  /** 給人看的原因 */
  message: string;
  /** 預約一段日期時卡住的日期（依日期排序）；只有 lift_taken 會帶 */
  blockedDates?: string[];
  /** 用同一個出廠序號的其他未除役的車（依新增順序）；只有 lift_serial_unconfirmed 會帶 */
  sameSerialLifts?: SameSerialLift[];
};

export type CommandResult<T> =
  | { ok: true; value: T; notifications: Notification[] }
  | { ok: false; error: RuleError };
