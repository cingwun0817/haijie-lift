import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, decodeSession, sessionSecret } from "@/auth/session-token";

// 沒有登入（或登入已過期）就不能進入平台頁面。這裡只看 cookie 的簽章和期限；
// 角色和狀態由各頁面和 Server Action 每次重新從資料庫檢查（requireViewer / requireManager）。
export function proxy(request: NextRequest) {
  const session = decodeSession(request.cookies.get(SESSION_COOKIE)?.value, sessionSecret(), new Date());
  if (!session) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/admin/:path*"],
};
