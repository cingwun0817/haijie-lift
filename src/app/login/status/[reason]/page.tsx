import { notFound } from "next/navigation";
import { BLOCKED_REASONS } from "@/auth/platform";
import { devModeEnabled } from "@/line/dev-mode";
import { StatusCard } from "./status-card";

export const dynamic = "force-dynamic";

/** 尚未加入、待啟用、已停用的人用 LINE 登入時看到的說明頁 */
export default async function LoginStatusPage({ params }: { params: Promise<{ reason: string }> }) {
  const { reason: raw } = await params;
  const reason = BLOCKED_REASONS.find((r) => r === raw);
  if (!reason) notFound();
  return (
    <StatusCard
      reason={reason}
      addFriendUrl={process.env.LINE_ADD_FRIEND_URL?.trim() || null}
      devMode={devModeEnabled()}
    />
  );
}
