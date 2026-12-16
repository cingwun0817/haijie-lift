import { healthResponse } from "@/health/health";
import { app } from "@/server/app";

export const dynamic = "force-dynamic";

/** 健康檢查：公開，不需要登入（src/proxy.ts 的 matcher 不含 /heartbeat，見 src/proxy.test.ts）。回應內容見 src/health/health.ts。 */
export async function GET(): Promise<Response> {
  return healthResponse(app().health);
}
