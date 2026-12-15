"use client";

import { ArrowLeftOutlined, HistoryOutlined } from "@ant-design/icons";
import { Button, Card, Descriptions, Empty, Flex, Tag, Timeline, Typography } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { LIFT_STATUS_LABEL, type AuditAction, type Lift, type LiftStatus } from "@/reservation/types";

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

const STATUS_COLOR: Record<LiftStatus, string> = { available: "success", maintenance: "warning", retired: "default" };

/** 時間軸上的顏色：取消、維修中、除役、報修用醒目的顏色 */
function colorOf(action: AuditAction): string {
  switch (action) {
    case "reservation.created":
    case "lift.maintenance_ended":
    case "repair.resolved":
      return "green";
    case "reservation.cancelled":
    case "lift.retired":
      return "gray";
    case "lift.maintenance_started":
    case "repair.reported":
      return "red";
    default:
      return "blue";
  }
}

export function LiftDetail({
  lift,
  label,
  siteName,
  openRepairs,
  upcoming,
  rows,
  since,
  earlier,
}: {
  lift: Lift;
  /** 廠區＋編號 */
  label: string;
  siteName: string;
  /** 待處理報修件數 */
  openRepairs: number;
  /** 今天以後的有效預約筆數 */
  upcoming: number;
  rows: TimelineRow[];
  /** 時間軸從哪一天（台灣時間）開始 */
  since: string;
  /** 「看更早」要帶的日期；沒有更早的紀錄時是 null */
  earlier: string | null;
}) {
  const router = useRouter();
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
          <Tag color={STATUS_COLOR[lift.status]}>{LIFT_STATUS_LABEL[lift.status]}</Tag>
          {openRepairs > 0 && <Tag color="gold">待處理報修 {openRepairs} 件</Tag>}
        </Flex>
      </div>

      <Card variant="borderless">
        <Descriptions
          column={{ xs: 1, sm: 2, lg: 3 }}
          items={[
            { key: "site", label: "所屬廠區", children: siteName || "—" },
            { key: "code", label: "編號", children: lift.code },
            { key: "name", label: "名稱或描述", children: lift.name || "—" },
            { key: "status", label: "狀態", children: LIFT_STATUS_LABEL[lift.status] },
            { key: "upcoming", label: "今天以後的有效預約", children: `${upcoming} 筆` },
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
              color: colorOf(r.action),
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
