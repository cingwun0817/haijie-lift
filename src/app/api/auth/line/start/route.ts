import { NextResponse } from "next/server";
import { authorizeUrl, lineLoginConfig, newLoginAttempt } from "@/auth/line-login";
import { saveLoginAttempt } from "@/auth/session";
import { redirectWithinSite } from "../redirect";

export const dynamic = "force-dynamic";

/** 按下「用 LINE 登入」：記下 state 和 nonce，導向 LINE 的授權頁 */
export async function GET() {
  const config = lineLoginConfig();
  if (!config) return redirectWithinSite("/login?error=line_not_configured");
  const attempt = newLoginAttempt();
  await saveLoginAttempt(attempt);
  return NextResponse.redirect(authorizeUrl(config, attempt));
}
