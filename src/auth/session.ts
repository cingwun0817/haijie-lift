import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { app } from "@/server/app";
import { canEnterAdmin, lineLoginOutcome, resolvePlatformAccess, type Viewer } from "./platform";
import type { LoginAttempt } from "./line-login";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  decodeSession,
  encodeSession,
  sessionSecret,
  type PlatformSession,
} from "./session-token";

const LOGIN_ATTEMPT_COOKIE = "haijie_line_login";
/** 從按下 LINE 登入到回到 callback 的時限 */
const LOGIN_ATTEMPT_MAX_AGE_SECONDS = 10 * 60;

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge,
});

const expiresAt = () => Date.now() + SESSION_MAX_AGE_SECONDS * 1000;

async function startSession(session: PlatformSession) {
  (await cookies()).set(SESSION_COOKIE, encodeSession(session, sessionSecret()), cookieOptions(SESSION_MAX_AGE_SECONDS));
}

export async function startSystemAdminSession(admin: { id: number; username: string }): Promise<void> {
  await startSession({ kind: "system_admin", adminId: admin.id, username: admin.username, expiresAt: expiresAt() });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function getSession(): Promise<PlatformSession | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return decodeSession(token, sessionSecret(), new Date());
}

/**
 * LINE Login（真正的或開發模式模擬的）拿到 LINE user ID 之後：
 * 已啟用的人建立 session 並回傳平台首頁；尚未加入、待啟用、已停用的人不建立 session，回傳對應的說明頁。
 */
export async function completeLineLogin(lineUserId: string): Promise<string> {
  const user = await app().rules.queries.findUserByLineUserId(lineUserId);
  const outcome = lineLoginOutcome(user);
  if (!outcome.ok || !user) {
    await endSession();
    return `/login/status/${outcome.ok ? "not_joined" : outcome.reason}`;
  }
  await startSession({ kind: "line", userId: user.id, expiresAt: expiresAt() });
  return "/";
}

/**
 * 平台的每個頁面和 Server Action 都要呼叫：依 session 重新讀出目前的角色和狀態。
 * 沒有登入就導向登入頁；不能使用平台（待啟用、已停用、已不存在）就導向說明頁。
 */
export async function requireViewer(): Promise<Viewer> {
  const access = await resolvePlatformAccess(app().rules, await getSession());
  if (access.kind === "anonymous") redirect("/login");
  if (access.kind === "blocked") redirect(`/login/status/${access.reason}`);
  return access.viewer;
}

/** 管理頁面用：角色為使用者的人導回平台首頁 */
export async function requireManager(): Promise<Viewer> {
  const viewer = await requireViewer();
  if (!canEnterAdmin(viewer)) redirect("/");
  return viewer;
}

export async function saveLoginAttempt(attempt: LoginAttempt): Promise<void> {
  (await cookies()).set(LOGIN_ATTEMPT_COOKIE, JSON.stringify(attempt), cookieOptions(LOGIN_ATTEMPT_MAX_AGE_SECONDS));
}

/** 取出並清掉這次 LINE 登入的 state 和 nonce；只能用一次 */
export async function takeLoginAttempt(): Promise<LoginAttempt | null> {
  const store = await cookies();
  const raw = store.get(LOGIN_ATTEMPT_COOKIE)?.value;
  store.delete(LOGIN_ATTEMPT_COOKIE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LoginAttempt>;
    return typeof parsed.state === "string" && typeof parsed.nonce === "string"
      ? { state: parsed.state, nonce: parsed.nonce }
      : null;
  } catch {
    return null;
  }
}
