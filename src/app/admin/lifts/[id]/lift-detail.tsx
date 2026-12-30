"use client";

import { ArrowLeftOutlined, HistoryOutlined } from "@ant-design/icons";
import { Button, Card, Descriptions, Empty, Flex, Tag, Timeline, Typography } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { LIFT_DISPLAY_STATUS_LABEL, liftCodeLabel, type AuditAction, type Lift, type LiftDisplayStatus } from "@/reservation/types";
import { liftDisplayStatus } from "../lift-rows";

/** 時間軸的一筆：只放畫面用得到的欄位，時間已經轉成台灣時間的文字 */
export type TimelineRow = {
  id: number;
  occurredAt: string;
  action: AuditAction;
  actionLabel: string;
  actorName: string;
  isSystemAdmin: boolean;
  actorRoleLabel: string;
  channelLabel: string;
  targetLabel: string;
  detail: string;
};

const STATUS_COLOR: Record<LiftDisplayStatus, string> = {
  available: "success",
  pending_check: "processing",
  maintenance: "warning",
  retired: "default",
};

/** 時間軸上的顏色：恢復可用是綠色，維修中和報修是紅色，取消和除役是灰色，其他是藍色 */
const ACTION_COLOR: Partial<Record<AuditAction, string>> = {
  "reservation.created": "green",
  "lift.maintenance_ended": "green",
  "repair.resolved": "green",
  "lift.maintenance_started": "red",
  "repair.reported": "red",
  "reservation.cancelled": "gray",
  "lift.retired": "gray",
};

export function LiftDetail({
  lift,
  label,
  siteName,
  openRepairs,
  rows,
  since,
  earlier,
}: {
  lift: Lift;
  /** 廠區＋出廠序號，當頁面標題 */
  label: string;
  siteName: string;
  /** 待處理報修件數 */
  openRepairs: number;
  rows: TimelineRow[];
  /** 時間軸從哪一天（台灣時間）開始 */
  since: string;
  /** 「看更早」要帶的日期；沒有更早的紀錄時是 null */
  earlier: string | null;
}) {
  const router = useRouter();
  // 顯示狀態：沒有車號的可預約車顯示進場檢查中
  const status = liftDisplayStatus(lift);
  const [loading, startTransition] = useTransition();
  const loadEarlier = (date: string) =>
    startTransition(() => router.push(`/admin/lifts/${lift.id}?since=${date}`, { scroll: false }));

  return (
    <Flex vertical gap={20}>
      <div>
        <Link href="/admin/lifts">
          <ArrowLeftOutlined /> 自走車列表
        </Link>
        <Flex align="center" gap={12} style={{ marginTop: 8 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {label}
          </Typography.Title>
          <Tag color={STATUS_COLOR[status]}>{LIFT_DISPLAY_STATUS_LABEL[status]}</Tag>
          {openRepairs > 0 && <Tag color="gold">待處理報修 {openRepairs} 件</Tag>}
        </Flex>
      </div>

      <Card variant="borderless">
        <Descriptions
          column={{ xs: 1, sm: 2, lg: 3 }}
          items={[
            { key: "site", label: "所屬廠區", children: siteName || "—" },
            { key: "serialNumber", label: "出廠序號", children: lift.serialNumber },
            { key: "code", label: "車號", children: liftCodeLabel(lift.code) },
            { key: "name", label: "名稱或描述", children: lift.name || "—" },
            { key: "status", label: "狀態", children: LIFT_DISPLAY_STATUS_LABEL[status] },
            { key: "repairs", label: "待處理報修", children: `${openRepairs} 件` },
            {
              key: "note",
              label: "備註",
              span: "filled",
              children: lift.note ? <span style={{ whiteSpace: "pre-wrap" }}>{lift.note}</span> : "—",
            },
          ]}
        />
      </Card>

      <Card
        variant="borderless"
        title="操作紀錄"
        extra={<Typography.Text type="secondary">{since} 起，最新的在最前面</Typography.Text>}
      >
        {rows.length === 0 ? (
          <Empty
            image={<HistoryOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
            styles={{ image: { height: 48 } }}
            description={`${since} 起沒有這台車的操作紀錄`}
          />
        ) : (
          <Timeline
            items={rows.map((r) => ({
              key: r.id,
              color: ACTION_COLOR[r.action] ?? "blue",
              title: <span style={{ whiteSpace: "nowrap" }}>{r.occurredAt}</span>,
              content: (
                <Flex vertical gap={2}>
                  <span>
                    <Typography.Text strong>{r.actionLabel}</Typography.Text> {r.targetLabel}
                  </span>
                  {r.detail && <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{r.detail}</span>}
                  <Typography.Text type="secondary">
                    {/* 系統管理員的名字就是角色，不再重複 */}
                    {r.isSystemAdmin ? r.actorName : `${r.actorName}（${r.actorRoleLabel}）`}・{r.channelLabel}
                  </Typography.Text>
                </Flex>
              ),
            }))}
          />
        )}
        <Flex justify="center" style={{ marginTop: 8 }}>
          {earlier ? (
            <Button icon={<HistoryOutlined />} loading={loading} onClick={() => loadEarlier(earlier)}>
              看更早
            </Button>
          ) : (
            <Typography.Text type="secondary">沒有更早的紀錄了</Typography.Text>
          )}
        </Flex>
      </Card>
    </Flex>
  );
}
