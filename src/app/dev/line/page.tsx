import { notFound } from "next/navigation";
import { devModeEnabled } from "@/line/dev-mode";
import { addDaysToDate, taipeiDate } from "@/lib/taipei-time";
import { snapshotAction } from "./actions";
import { LineSimulator } from "./line-simulator";

export const dynamic = "force-dynamic";
export const metadata = { title: "LINE 模擬器（開發模式）" };


export default async function DevLinePage() {
  // 開發模式沒有開啟時，這個頁面不存在
  if (!devModeEnabled()) notFound();
  // 日期選擇器的範圍：台灣時間的今天到 14 天後
  const today = taipeiDate(new Date());
  const { identities } = await snapshotAction(null);
  const selected = identities[0]?.lineUserId ?? null;
  const initial = await snapshotAction(selected);
  return (
    <LineSimulator
      initial={initial}
      initialSelected={selected}
      today={today}
      maxDate={addDaysToDate(today, 14)}
    />
  );
}
