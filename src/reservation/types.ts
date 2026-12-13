// 預約規則模組的領域型別。名詞以 GLOSSARY.md 為準。

/** 執行指令的操作者：某位使用者或管理者。 */
export type Actor =
  | { type: "admin"; adminId: number }
  | { type: "user"; userId: number };

/** 每個指令都帶上操作者與「現在時間」（由外部傳入，模組內不讀系統時鐘）。 */
export type CommandContext = {
  actor: Actor;
  now: Date;
};

/** 自走車狀態：可預約、維修中、已除役。 */
export type LiftStatus = "available" | "maintenance" | "retired";

/** 自走車 */
export type Lift = {
  id: number;
  /** 編號，唯一；格式不寫死 */
  code: string;
  /** 名稱或描述 */
  name: string;
  note: string;
  status: LiftStatus;
};

export type AuditAction = "lift.created" | "lift.updated";

export type AuditTarget = { type: "lift"; id: number };

/** 操作紀錄：誰、何時、對哪個目標、做了什麼。只能新增。 */
export type AuditEntry = {
  id: number;
  occurredAt: Date;
  actor: Actor;
  action: AuditAction;
  target: AuditTarget;
  /** 內容摘要，例如變更前後的欄位 */
  summary: Record<string, unknown>;
};

/** 應推播給某位使用者的通知；真正送出由外層負責。 */
export type Notification = {
  userId: number;
  kind: string;
};

export type RuleErrorCode = "lift_code_taken" | "lift_not_found" | "invalid_input";

export type RuleError = {
  code: RuleErrorCode;
  /** 給人看的原因 */
  message: string;
};

export type CommandResult<T> =
  | { ok: true; value: T; notifications: Notification[] }
  | { ok: false; error: RuleError };
