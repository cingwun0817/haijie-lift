import { healthResponse } from "@/health/health";
import { app } from "@/server/app";

export const dynamic = "force-dynamic";

/** 健康檢查：公開，不需要登入（src/proxy.ts 的登入檢查不含 /api）。回應內容見 src/health/health.ts。 */
export async function GET(): Promise<Response> {
  return healthResponse(app().health);
}
