"use client";

import { LeftOutlined, RightOutlined, ThunderboltOutlined, WarningFilled } from "@ant-design/icons";
import { Button, Card, DatePicker, Empty, Flex, Table, Tag, Typography, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import {
  UNCHARGED_MONTHLY_LIMIT,
  UNCHARGED_VIOLATION_STATUS_LABEL,
  type UnchargedMonthCount,
  type UnchargedViolationStatus,
} from "@/reservation/types";

/** 列表的一筆違規：只放畫面用得到的欄位，日期和時間已經轉成台灣時間的文字 */
export type ViolationRow = {
  id: number;
  usageDate: string;
  usageDateLabel: string;
  /** 回報當時的廠區＋車號 */
  lift: string;
  liftName: string;
  serialNumber: string;
  userId: number;
  userName: string;
  reporterName: string;
  reportedAt: string;
  status: UnchargedViolationStatus;
};

export type CountRow = UnchargedMonthCount;

/** YYYY-MM 加減月份 */
function shiftMonth(month: string, months: number): string {
  return dayjs(`${month}-01`).add(months, "month").format("YYYY-MM");
}

function monthLabel(month: string): string {
  const [year, mm] = month.split("-");
  return `${year} 年 ${Number(mm)} 月`;
}

export function UnchargedTable({
  month,
  thisMonth,
  violations,
  counts,
}: {
  month: string;
  /** 台灣時間的本月（YYYY-MM） */
  thisMonth: string;
  violations: ViolationRow[];
  counts: CountRow[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  // 本月是預設值，不寫進網址
  const go = (m: string) => startTransition(() => router.push(m === thisMonth ? pathname : `${pathname}?month=${m}`, { scroll: false }));
  const reached = new Set(counts.filter((c) => c.reachedLimit).map((c) => c.userId));

  const columns: TableColumnsType<ViolationRow> = [
    {
      title: "使用日",
      dataIndex: "usageDateLabel",
      width: 120,
      render: (d: string) => <span style={{ whiteSpace: "nowrap" }}>{d}</span>,
    },
    {
      title: "自走車",
      key: "lift",
      width: 180,
      render: (_, r) => (
        <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
          <Typography.Text strong ellipsis>
            {r.lift}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {r.serialNumber}　{r.liftName}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      title: "使用者",
      key: "user",
      width: 150,
      render: (_, r) => (
        <Flex align="center" gap={6}>
          <span>{r.userName}</span>
          {reached.has(r.userId) && <WarningFilled style={{ color: "#dc2626" }} aria-label={`本月已達 ${UNCHARGED_MONTHLY_LIMIT} 次`} />}
        </Flex>
      ),
    },
    { title: "回報人", dataIndex: "reporterName", width: 120, ellipsis: true },
    {
      title: "回報時間",
      dataIndex: "reportedAt",
      width: 150,
      render: (at: string) => <span style={{ whiteSpace: "nowrap" }}>{at}</span>,
    },
    {
      title: "狀態",
      dataIndex: "status",
      width: 90,
      render: (s: UnchargedViolationStatus) => (
        <Tag color={s === "active" ? "red" : "default"} variant="filled">
          {UNCHARGED_VIOLATION_STATUS_LABEL[s]}
        </Tag>
      ),
    },
  ];

  const countColumns: TableColumnsType<CountRow> = [
    { title: "使用者", dataIndex: "userName", ellipsis: true },
    {
      title: "次數",
      dataIndex: "count",
      width: 150,
      render: (count: number, c) => (
        <Flex align="center" gap={8}>
          <Typography.Text strong={c.reachedLimit} type={c.reachedLimit ? "danger" : undefined}>
            {`${count} 次`}
          </Typography.Text>
          {c.reachedLimit && (
            <Tag color="red" variant="solid">
              {`已達 ${UNCHARGED_MONTHLY_LIMIT} 次`}
            </Tag>
          )}
        </Flex>
      ),
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            未充電違規
          </Typography.Title>
          <Typography.Text type="secondary">
            工務人員在聊天室回報的未充電違規；違規算在使用日所在的月份，每人當月達 {UNCHARGED_MONTHLY_LIMIT} 次以上會標出來
          </Typography.Text>
        </div>
        <Flex align="center" gap={8} wrap>
          <Button icon={<LeftOutlined />} aria-label="上個月" onClick={() => go(shiftMonth(month, -1))} disabled={pending} />
          <DatePicker
            picker="month"
            aria-label="選擇月份"
            allowClear={false}
            value={dayjs(`${month}-01`)}
            format="YYYY 年 M 月"
            onChange={(d) => d && go(d.format("YYYY-MM"))}
            style={{ width: 150 }}
          />
          <Button icon={<RightOutlined />} aria-label="下個月" onClick={() => go(shiftMonth(month, 1))} disabled={pending} />
          {month !== thisMonth && (
            <Button onClick={() => go(thisMonth)} disabled={pending}>
              本月
            </Button>
          )}
        </Flex>
      </Flex>

      <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
        <Flex vertical gap={20}>
          <Card title={`${monthLabel(month)}每人違規次數`} variant="borderless" styles={{ body: { padding: 0 } }}>
            <Table<CountRow>
              rowKey="userId"
              columns={countColumns}
              dataSource={counts}
              pagination={false}
              size="small"
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="這個月沒有違規" /> }}
            />
          </Card>

          <Card title={`${monthLabel(month)}的違規（${violations.length} 筆）`} variant="borderless" styles={{ body: { padding: 0 } }}>
            <Table<ViolationRow>
              rowKey="id"
              columns={columns}
              dataSource={violations}
              pagination={{ pageSize: 50, hideOnSinglePage: true }}
              scroll={{ x: 820 }}
              locale={{
                emptyText: (
                  <Empty
                    image={<ThunderboltOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
                    styles={{ image: { height: 48 } }}
                    description="這個月沒有未充電違規"
                  />
                ),
              }}
            />
          </Card>
        </Flex>
      </div>
    </Flex>
  );
}
