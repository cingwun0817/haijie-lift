import { exchangeCodeForLineUserId, lineLoginConfig } from "@/auth/line-login";
import { completeLineLogin, takeLoginAttempt } from "@/auth/session";
import { redirectWithinSite as to } from "../redirect";

export const dynamic = "force-dynamic";

/** LINE 授權後導回這裡：驗證 state，換到 LINE user ID，再依使用者的狀態進平台或看說明頁 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const config = lineLoginConfig();
  if (!config) return to("/login?error=line_not_configured");

  const attempt = await takeLoginAttempt();
  // 使用者在 LINE 的授權頁按了取消
  if (url.searchParams.get("error")) return to("/login?error=line_cancelled");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!attempt || !code || !state || state !== attempt.state) return to("/login?error=line_failed");

  let lineUserId: string;
  try {
    lineUserId = await exchangeCodeForLineUserId(config, code, attempt.nonce);
  } catch (err) {
    console.error("[line-login] 登入失敗", err);
    return to("/login?error=line_failed");
  }
  return to(await completeLineLogin(lineUserId));
}
