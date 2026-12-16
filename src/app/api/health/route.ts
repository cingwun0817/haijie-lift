import { app } from "@/server/app";

export const dynamic = "force-dynamic";

/** 健康檢查：公開，不需要登入。回應內容見 src/health/health.ts。 */
export async function GET(): Promise<Response> {
  const { httpStatus, body } = await app().health.check();
  return Response.json(body, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
}
