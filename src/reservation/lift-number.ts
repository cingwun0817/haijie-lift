/**
 * 整理自走車的出廠序號和車號：全形的英數字和符號轉成半形，連續的空白（含全形空白）併成一個半形空白，去掉頭尾空白。
 * 中文輸入法打出的「１９８２７」因此和「19827」是同一個序號。大小寫不變（「a2」和「A2」是不同的編號）。
 *
 * 不用 NFKC：它還會改掉「①」「㎡」這類字，存進去的會和車身或貼紙上的字不一樣。
 */
export function normalizeLiftNumber(raw: string): string {
  return raw
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, " ")
    .trim();
}
