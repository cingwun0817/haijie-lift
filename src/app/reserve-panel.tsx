"use client";

import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import { Button, Drawer, Flex, Typography } from "antd";
import { useState } from "react";
import { formatShortRangeLabel } from "@/lib/taipei-time";
import { oaMessageUrl, opensLineApp } from "@/line/oa-message";
import { dayCount } from "@/reservation/reservation-days";
import { formatReservationText } from "@/reservation/reservation-text";
import type { DateRange } from "@/reservation/types";
import styles from "./available-lifts.module.css";

/** 按「預約」時選的車和日期；以廠區＋出廠序號稱呼車子 */
export type ReserveTarget = { liftId: number; siteName: string; serialNumber: string; range: DateRange };

/** 不能直接開啟 LINE 時：顯示預約文字，讓使用者複製後自己貼到聊天室 */
function CopyText({ text }: { text: string }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      // 不是 HTTPS 或瀏覽器不允許時不能寫入剪貼簿
      setResult("failed");
    }
  };
  return (
    <>
      <Typography.Text>請複製這段文字，貼到 LINE 官方帳號的聊天室傳送：</Typography.Text>
      <div className={styles.reserveText}>{text}</div>
      <Button
        type="primary"
        className={styles.reserveMain}
        icon={result === "copied" ? <CheckOutlined /> : <CopyOutlined />}
        onClick={copy}
      >
        {result === "copied" ? "已複製" : "複製"}
      </Button>
      <div role="status">
        {result === "failed" && <Typography.Text type="danger">無法自動複製，請選取上面的文字自己複製。</Typography.Text>}
      </div>
    </>
  );
}

/** 確認面板的內容。accountId 是 null（設定取不出官方帳號 ID）或 canOpenLine 是 false（電腦）時改成複製文字 */
export function ReserveConfirm({
  lift,
  today,
  accountId,
  canOpenLine,
}: {
  lift: ReserveTarget;
  today: string;
  accountId: string | null;
  canOpenLine: boolean;
}) {
  const { range } = lift;
  const text = formatReservationText(lift, range);
  const rows = [
    ["廠區", lift.siteName],
    ["出廠序號", lift.serialNumber],
    ["日期", formatShortRangeLabel(range, today)],
    ["天數", `共 ${dayCount(range)} 天`],
  ];
  return (
    <Flex vertical gap={16} className={styles.reserve}>
      <dl className={styles.reserveRows}>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Typography.Text type="secondary">現在還沒有預約。到 LINE 按傳送後，再依指示完成預約。</Typography.Text>
      {accountId && canOpenLine ? (
        <Button type="primary" className={styles.reserveMain} href={oaMessageUrl(accountId, text)}>
          到 LINE 預約
        </Button>
      ) : (
        <CopyText key={text} text={text} />
      )}
    </Flex>
  );
}

/** 按「預約」後從底部滑出的確認面板。這裡不建立預約，預約在 LINE 聊天室成立 */
export function ReservePanel({
  lift,
  open,
  today,
  accountId,
  onClose,
}: {
  /** 最近一次按「預約」的車；關閉後仍保留，收合動畫才不會變成空白。null 是還沒按過 */
  lift: ReserveTarget | null;
  open: boolean;
  today: string;
  accountId: string | null;
  onClose: () => void;
}) {
  return (
    <Drawer
      title="確認預約內容"
      placement="bottom"
      size="auto"
      styles={{ section: { maxHeight: "90dvh" } }}
      open={open}
      onClose={onClose}
      destroyOnHidden
    >
      {/* 按了按鈕才會有 lift，所以這時一定在瀏覽器裡，可以讀 navigator */}
      {lift && <ReserveConfirm lift={lift} today={today} accountId={accountId} canOpenLine={opensLineApp(navigator)} />}
    </Drawer>
  );
}
