import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, decodeSession, sessionSecret } from "@/auth/session-token";

// 沒有登入就不能進入後台頁面。Server Action 另外在內部檢查（requireAdmin）。
export function proxy(request: NextRequest) {
  const session = decodeSession(request.cookies.get(SESSION_COOKIE)?.value, sessionSecret(), new Date());
  if (!session) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
