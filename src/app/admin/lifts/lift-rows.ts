// 平台上自走車的顯示和搜尋：同時列出車號和出廠序號，任一個都能搜尋；沒有車號的顯示「進場檢查中」。純函式，不讀資料庫。

import {
  LIFT_DISPLAY_STATUS_LABEL,
  liftCodeLabel,
  liftLabel,
  type Lift,
  type LiftDisplayStatus,
  type LiftStatus,
  type Site,
} from "@/reservation/types";

/** 畫面上顯示的狀態，優先順序是已除役、維修中、進場檢查中（沒有車號）、可預約 */
export function liftDisplayStatus(lift: Pick<Lift, "status" | "code">): LiftDisplayStatus {
  if (lift.status === "available" && lift.code === null) return "pending_check";
  return lift.status;
}

/** 顯示狀態的排列順序：狀態統計、狀態篩選和狀態說明都依這個順序 */
export const LIFT_DISPLAY_STATUS_ORDER: readonly LiftDisplayStatus[] = ["available", "pending_check", "maintenance", "retired"];

const LIFT_DISPLAY_STATUS_TEXT: Record<LiftDisplayStatus, string> = {
  available: "已有車號，可以被預約。",
  pending_check: "剛進廠區或剛換廠區，還沒有車號，不能被預約；填上車號後自動變成可預約。",
  maintenance: "由管理者設定，不能被預約或使用；解除後才能再被預約。",
  retired: "永久不再使用，不能被預約；過去的預約紀錄會保留。",
};

/** 狀態欄 ⓘ 的說明，每個狀態一行；桌機的表頭和手機的狀態篩選共用 */
export const LIFT_DISPLAY_STATUS_HELP: readonly { status: LiftDisplayStatus; label: string; text: string }[] =
  LIFT_DISPLAY_STATUS_ORDER.map((status) => ({ status, label: LIFT_DISPLAY_STATUS_LABEL[status], text: LIFT_DISPLAY_STATUS_TEXT[status] }));

/** 狀態統計的一項：全部（未除役的車），或某個顯示狀態的台數；note 是標籤旁邊的小字 */
export type LiftStat = { key: "all" | LiftDisplayStatus; label: string; value: number; note?: string };

/** 自走車頁上方的狀態統計：全部（不含已除役）加上四個顯示狀態的台數；電腦版的統計卡片和手機的一行統計共用 */
export function liftStats(lifts: Pick<Lift, "status" | "code">[]): LiftStat[] {
  const counts: Record<LiftDisplayStatus, number> = { available: 0, pending_check: 0, maintenance: 0, retired: 0 };
  for (const lift of lifts) counts[liftDisplayStatus(lift)]++;
  return [
    { key: "all", label: "全部", value: lifts.length - counts.retired, note: "不含已除役" },
    ...LIFT_DISPLAY_STATUS_ORDER.map((status) => ({ key: status, label: LIFT_DISPLAY_STATUS_LABEL[status], value: counts[status] })),
  ];
}

/** 列表上的車號；進場檢查中（還沒有車號）時是「進場檢查中」 */
export function liftCodeText(lift: Pick<Lift, "code">): string {
  return liftCodeLabel(lift.code);
}

/** 列表的搜尋：廠區、車號（或「進場檢查中」）、出廠序號、名稱、備註，任一個包含關鍵字就符合（不分大小寫）；關鍵字空白時都符合 */
export function matchesLiftKeyword(lift: Pick<Lift, "code" | "serialNumber" | "name" | "note">, siteName: string, keyword: string): boolean {
  const k = keyword.trim().toLowerCase();
  if (!k) return true;
  return [siteName, liftCodeText(lift), lift.serialNumber, lift.name, lift.note].some((v) => v.toLowerCase().includes(k));
}

/** 下拉選單的選項：「廠區 車號（出廠序號）」，選單的搜尋用車號或出廠序號都找得到 */
export function liftOptionLabel(lift: Pick<Lift, "code" | "serialNumber">, siteName: string): string {
  return `${liftLabel(siteName, lift.code)}（${lift.serialNumber}）`;
}

/** 列表的篩選條件：廠區可以是「全部」；顯示狀態可以選好幾個，沒有選（空陣列）時不列已除役的車，有關鍵字時才一起列出 */
export type LiftFilter = { siteId: number | "all"; statuses: LiftDisplayStatus[]; keyword: string };

/** 顯示狀態的篩選：有選時照選的列；沒選時不列已除役的車，除非有輸入關鍵字（同出廠序號的車要全部找得到） */
function matchesLiftStatuses(lift: Lift, { statuses, keyword }: LiftFilter): boolean {
  if (statuses.length > 0) return statuses.includes(liftDisplayStatus(lift));
  return lift.status !== "retired" || keyword.trim() !== "";
}

/** 還在做進場檢查的車：沒有車號、未除役。維修中的也算（畫面上的狀態顯示維修中），一樣還要補車號 */
function isPendingCheck(lift: Pick<Lift, "status" | "code">): boolean {
  return lift.code === null && lift.status !== "retired";
}

/** 車號的自然排序：數字部分照數值比（2 在 10 前面，A2 在 A10 前面） */
const CODE_ORDER = new Intl.Collator("zh-Hant", { numeric: true });

/** 同廠區內車號的順序；沒有車號的（只剩已除役的車）排最後 */
function compareLiftCodes(a: string | null, b: string | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return CODE_ORDER.compare(a, b);
}

/**
 * 依廠區、顯示狀態、關鍵字篩出自走車；表格和手機的卡片清單共用。
 * 進場檢查中的車排最前面（不分廠區，越晚新增的越前面），其餘依廠區的順序、同廠區內依車號排
 */
export function filterLifts(lifts: Lift[], sites: Pick<Site, "id" | "name">[], filter: LiftFilter): Lift[] {
  const names = new Map(sites.map((s) => [s.id, s.name]));
  const order = new Map(sites.map((s, i) => [s.id, i]));
  return lifts
    .filter((l) => filter.siteId === "all" || l.siteId === filter.siteId)
    .filter((l) => matchesLiftStatuses(l, filter))
    .filter((l) => matchesLiftKeyword(l, names.get(l.siteId) ?? "", filter.keyword))
    .sort((a, b) => {
      const [aPending, bPending] = [isPendingCheck(a), isPendingCheck(b)];
      if (aPending !== bPending) return aPending ? -1 : 1;
      if (aPending) return b.id - a.id;
      return (order.get(a.siteId) ?? 0) - (order.get(b.siteId) ?? 0) || compareLiftCodes(a.code, b.code);
    });
}

/** 一台車可以做的操作：編輯、換廠區，再加上可以改成的狀態 */
export type LiftAction = { kind: "edit" } | { kind: "move" } | { kind: "status"; to: LiftStatus };

/** 目前狀態可以改成哪些狀態；已除役是永久的 */
const NEXT_STATUSES: Record<LiftStatus, LiftStatus[]> = {
  available: ["maintenance", "retired"],
  maintenance: ["available", "retired"],
  retired: [],
};

/** 依序列出一台車可以做的操作；已除役的車只能編輯（而且只能改備註）。桌面版的按鈕和下拉選單、手機版的「⋯」選單都從這裡產生 */
export function liftActions(lift: Pick<Lift, "status">): LiftAction[] {
  if (lift.status === "retired") return [{ kind: "edit" }];
  return [{ kind: "edit" }, { kind: "move" }, ...NEXT_STATUSES[lift.status].map((to) => ({ kind: "status" as const, to }))];
}

/** 手機卡片「⋯」選單的一項：操作項目，或編輯、換廠區和狀態變更之間的分隔線 */
export type LiftMenuEntry = LiftAction | { kind: "divider" };

/** 手機卡片的「⋯」選單攤平列出：編輯、換廠區、分隔線、可以改成的狀態；已除役時只有編輯，不放分隔線 */
export function liftMenuEntries(lift: Pick<Lift, "status">): LiftMenuEntry[] {
  const actions = liftActions(lift);
  const basic = actions.filter((a) => a.kind !== "status");
  const statuses = actions.filter((a) => a.kind === "status");
  return statuses.length === 0 ? basic : [...basic, { kind: "divider" }, ...statuses];
}

/**
 * 設定狀態、換廠區處理後，對話框要不要繼續鎖住（見 manageModalProps）：成立後鎖到按「完成」；
 * 失敗，或換廠區還要管理者確認（什麼都還沒改）時解開
 */
export function liftDialogLockedAfter(result: { ok: boolean; status?: "needs_confirmation" | "moved" }): boolean {
  return result.ok && result.status !== "needs_confirmation";
}
