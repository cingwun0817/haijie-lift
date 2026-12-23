import { liftLabel, RESERVATION_MAX_DAYS, type SameSerialLift } from "@/reservation/types";

/**
 * 規則比較多的欄位，標籤旁 ⓘ 的說明文字（#149）。簡單的欄位（名字、電話、備註等）不加。
 */

/** 出廠序號：新增（create）、編輯時能修正（correct）、編輯時不能修正（readonly）、已除役的車（retired，誰都不能修正） */
export function serialNumberHint(mode: "create" | "correct" | "readonly" | "retired"): string {
  switch (mode) {
    case "create":
      return "車子出廠就有的編號；和未除役的車重複時，要先確認才能儲存";
    case "correct":
      return "車子出廠就有的編號，只在填錯時修正；和其他未除役的車重複時，要先確認才能儲存";
    case "readonly":
      return "車子出廠就有的編號，不能修改；填錯時請最高管理者修正";
    case "retired":
      return "車子出廠就有的編號；已除役的車不能修改";
  }
}

/** 出廠序號和其他未除役的車重複時的提示：列出全部那些車的廠區和車號，沒有車號的顯示「進場檢查中」 */
export function sameSerialPrompt(lifts: readonly SameSerialLift[]): string {
  return `${lifts.map((l) => liftLabel(l.siteName, l.code)).join("、")} 也是這個出廠序號，確定要儲存嗎？`;
}

/** 車號：currentCode 是目前的車號，新增、進場檢查中和換廠區時是 null（可以先空著） */
export function liftCodeHint(currentCode: string | null): string {
  return currentCode === null
    ? "進場檢查完的編號，可以先空著；空著時是進場檢查中，不能被預約。同一廠區內不能重複"
    : "進場檢查完的編號，同一廠區內不能重複；不能清空，換廠區時才會清空";
}

/** 車號：已除役的車，不論有沒有車號都不能改 */
export const LIFT_CODE_RETIRED_HINT = "進場檢查完的編號；已除役的車不能修改";

/** 補登預約的開始日 – 結束日 */
export const RESERVE_DATES_HINT = `開始日不限，可以補登過去；每段最多 ${RESERVATION_MAX_DAYS} 天，更長請分兩段`;

/** 取消／改派：要處理的日子 */
export const MANAGE_DAYS_HINT = "可以只選其中連續的幾天；只處理中間幾天時，前後會拆成兩段";

/** 取消／改派：改派到另一台車 */
export const REASSIGN_LIFT_HINT = "只列出那幾天都空著的車，可以是別的廠區";
