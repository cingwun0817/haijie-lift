"use client";

import { Alert, Button, Flex, Typography } from "antd";
import Link from "next/link";
import { formatShortRangeLabel } from "@/lib/taipei-time";
import {
  failedNotificationText,
  type CancelledReservationItem,
  type NotifiedReservationItem,
} from "../reservations/reservation-rows";

/** 完成畫面的清單上，這筆預約的 LINE 通知有沒有發送；發送失敗用紅字 */
function NotificationResult({ result }: { result: "sent" | "failed" }) {
  return <Typography.Text type={result === "failed" ? "danger" : "secondary"}>{result === "failed" ? "發送失敗" : "已發送"}</Typography.Text>;
}

/**
 * 因自走車異動而取消（或確認後會取消）的預約清單，每筆一列：日期、預約人；一列放不下時（手機）換行，不擠掉內容。
 * today 是台灣時間的今天（YYYY-MM-DD），由伺服器傳入；不是今年的日期加上年份。
 * done 是完成畫面：每筆標出 LINE 通知的結果，並附上「查看當天」連結給管理者改派
 */
export function ReservationList({
  items,
  today,
  done,
}: {
  items: (CancelledReservationItem & Partial<NotifiedReservationItem>)[];
  today: string;
  done?: boolean;
}) {
  return (
    <Flex vertical style={{ border: "1px solid #e5e7eb", borderRadius: 8, maxHeight: 320, overflowY: "auto" }}>
      {items.map((r, i) => (
        <Flex
          key={r.id}
          align="center"
          justify="space-between"
          wrap
          gap="4px 12px"
          style={{ padding: "10px 16px", borderTop: i === 0 ? undefined : "1px solid #f1f5f9" }}
        >
          <Flex gap="0 12px" align="center" wrap style={{ minWidth: 0 }}>
            <Typography.Text strong style={{ minWidth: 92 }}>
              {formatShortRangeLabel({ from: r.date, to: r.endDate }, today)}
            </Typography.Text>
            <Typography.Text ellipsis>{r.userName}</Typography.Text>
          </Flex>
          {done && (
            <Flex gap={12} align="center" style={{ flexShrink: 0, marginInlineStart: "auto" }}>
              {r.notification && <NotificationResult result={r.notification} />}
              <Link href={`/admin?date=${r.date}`}>查看當天</Link>
            </Flex>
          )}
        </Flex>
      ))}
    </Flex>
  );
}

/** 設定狀態和換廠區的完成畫面：做了什麼（change）、發送失敗要另外聯絡的人，和被取消的預約清單 */
export function CancelledDone({
  change,
  cancelled,
  today,
  onClose,
}: {
  change: string;
  cancelled: NotifiedReservationItem[];
  today: string;
  onClose: () => void;
}) {
  const failed = failedNotificationText(cancelled);
  return (
    <Flex vertical gap={16} style={{ marginTop: 16 }}>
      <Typography.Paragraph style={{ margin: 0 }}>
        {`${change}，並取消了以下 ${cancelled.length} 筆預約，每筆標出預約人的 LINE 通知有沒有發送。需要改派時，點「查看當天」找那天還能預約的自走車。`}
      </Typography.Paragraph>
      {failed && <Alert type="error" showIcon title={failed} />}
      <ReservationList items={cancelled} today={today} done />
      <Flex justify="flex-end">
        <Button type="primary" onClick={onClose}>
          完成
        </Button>
      </Flex>
    </Flex>
  );
}
