import { app } from "@/server/app";

export const dynamic = "force-dynamic";

/** LINE Messaging API 的 webhook。簽章驗證和事件處理都在 LINE 轉接層。 */
export async function POST(request: Request): Promise<Response> {
  // 簽章要對原始 body 計算，所以先讀成文字，不要先解析 JSON
  const body = await request.text();
  const { status } = await app().line.handleWebhook(body, request.headers.get("x-line-signature"));
  return new Response(null, { status });
}
