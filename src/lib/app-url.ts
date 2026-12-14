// 平台對外的網址，來自環境變數 APP_BASE_URL。LINE Login 的 callback、圖文選單的「開啟平台」
// 和啟用推播裡的平台連結都從這裡組出來。

type Env = Record<string, string | undefined>;

/** APP_BASE_URL 去掉結尾的斜線；沒有設定、或不是 http(s) 網址時回傳 null */
export function appBaseUrl(env: Env = process.env): string | null {
  const raw = env.APP_BASE_URL?.trim().replace(/\/+$/, "");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? raw : null;
  } catch {
    return null;
  }
}

/** 平台首頁的網址（例如 https://lift.example.com/）；沒有設定 APP_BASE_URL 時回傳 null */
export function platformUrl(env: Env = process.env): string | null {
  const base = appBaseUrl(env);
  return base ? `${base}/` : null;
}
