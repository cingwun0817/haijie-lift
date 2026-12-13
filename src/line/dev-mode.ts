// 開發模式：在瀏覽器裡模擬 LINE 使用者，不用官方帳號就能測完整流程。
// 用環境變數 DEV_MODE=true 開啟；正式環境（NODE_ENV=production）一定關閉。

type Env = Partial<Record<"DEV_MODE" | "NODE_ENV", string>>;

export function devModeEnabled(env: Env = process.env): boolean {
  return env.DEV_MODE === "true" && env.NODE_ENV !== "production";
}

/** 啟動時檢查：正式環境設定了 DEV_MODE 就拒絕啟動，避免以為開著其實關著（或反過來）。 */
export function assertDevModeAllowed(env: Env = process.env): void {
  if (env.NODE_ENV === "production" && env.DEV_MODE === "true") {
    throw new Error("正式環境不能開啟開發模式：請移除 DEV_MODE");
  }
}
