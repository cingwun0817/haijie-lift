// 依環境變數決定 LINE 的回覆和推播送到哪裡：
// - 開發模式：記錄用的假客戶端（給 LINE 模擬器顯示），不會真的送到 LINE
// - 非開發模式且設定了 LINE_CHANNEL_ACCESS_TOKEN：真正的 Messaging API
// - 其他：尚未設定，送出時丟出錯誤，由轉接層記錄

import { devModeEnabled } from "./dev-mode";

type Env = Partial<Record<"DEV_MODE" | "NODE_ENV" | "LINE_CHANNEL_ACCESS_TOKEN", string>>;

export type LineClientChoice =
  | { kind: "recording" }
  | { kind: "messaging-api"; accessToken: string }
  | { kind: "unconfigured" };

export function chooseLineClient(env: Env = process.env): LineClientChoice {
  if (devModeEnabled(env)) return { kind: "recording" };
  const accessToken = env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  return accessToken ? { kind: "messaging-api", accessToken } : { kind: "unconfigured" };
}
