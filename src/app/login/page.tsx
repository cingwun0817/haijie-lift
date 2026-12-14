import { redirect } from "next/navigation";
import { lineLoginConfig } from "@/auth/line-login";
import { resolvePlatformAccess } from "@/auth/platform";
import { getSession } from "@/auth/session";
import { devModeEnabled } from "@/line/dev-mode";
import { app } from "@/server/app";
import { LoginCard, type LoginError } from "./login-card";

export const dynamic = "force-dynamic";

const ERRORS: readonly LoginError[] = ["line_not_configured", "line_cancelled", "line_failed"];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  // 已經登入而且還能使用平台時，直接進平台
  const access = await resolvePlatformAccess(app().rules, await getSession());
  if (access.kind === "ok") redirect("/");
  const { error: raw } = await searchParams;
  return (
    <LoginCard
      isDev={process.env.NODE_ENV !== "production"}
      lineLoginEnabled={lineLoginConfig() !== null}
      devMode={devModeEnabled()}
      error={ERRORS.find((e) => e === raw) ?? null}
    />
  );
}
