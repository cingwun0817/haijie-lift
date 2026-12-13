import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  decodeSession,
  encodeSession,
  sessionSecret,
  type AdminSession,
} from "./session-token";

export async function startAdminSession(admin: { id: number; username: string }): Promise<void> {
  const session: AdminSession = {
    adminId: admin.id,
    username: admin.username,
    expiresAt: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
  };
  (await cookies()).set(SESSION_COOKIE, encodeSession(session, sessionSecret()), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function endAdminSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function getAdminSession(): Promise<AdminSession | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return decodeSession(token, sessionSecret(), new Date());
}

/** 沒有登入就導向登入頁。每個後台頁面和 Server Action 都要呼叫。 */
export async function requireAdmin(): Promise<AdminSession> {
  const session = await getAdminSession();
  if (!session) redirect("/login");
  return session;
}
