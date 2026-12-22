import { siteCookie } from "@/app/available-lifts-input";

/**
 * 記住這台裝置上次選的廠區。由伺服器寫 cookie：iPhone 會把網頁用 document.cookie 寫的 cookie 縮短到 7 天。
 * 只存一個廠區 id，讀出來時會再確認廠區還能不能選，所以不檢查登入。
 */
export async function POST(request: Request): Promise<Response> {
  const siteId = Number(new URL(request.url).searchParams.get("site"));
  if (!Number.isSafeInteger(siteId) || siteId <= 0) return new Response(null, { status: 400 });
  return new Response(null, { status: 204, headers: { "Set-Cookie": siteCookie(siteId) } });
}
