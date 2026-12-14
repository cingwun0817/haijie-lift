"use client";

import { CalendarOutlined, CarOutlined, ToolOutlined } from "@ant-design/icons";
import { Button, Card, DatePicker, Empty, Flex, Table, Tag, Tooltip, Typography, theme, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { formatDateLabel, formatMonthDay, weekdayOf } from "@/lib/taipei-time";
import { LIFT_STATUS_LABEL, type LiftDayState } from "@/reservation/types";

type LiftSummary = { id: number; code: string; name: string };
type Cell = {
  date: string;
  state: LiftDayState;
  userName: string | null;
  /** 預約人目前的電話和工種（顯示用的文字）；沒有填時是 null */
  userPhone: string | null;
  userTrade: string | null;
};
type Row = { lift: LiftSummary; cells: Cell[] };

export type BoardData = { dates: string[]; rows: Row[] };

function CellView({ cell }: { cell: Cell }) {
  if (cell.state === "maintenance") {
    return (
      <Tag icon={<ToolOutlined />} color="orange" variant="filled" style={{ marginInlineEnd: 0 }}>
        {LIFT_STATUS_LABEL.maintenance}
      </Tag>
    );
  }
  if (cell.state === "reserved") {
    return (
      <Tooltip
        title={
          <>
            <div>
              {formatDateLabel(cell.date)} 由 {cell.userName} 預約
            </div>
            <div>電話：{cell.userPhone ?? "未填"}</div>
            <div>工種：{cell.userTrade ?? "未填"}</div>
          </>
        }
      >
        <Tag
          color="blue"
          variant="filled"
          style={{ marginInlineEnd: 0, maxWidth: 84, overflow: "hidden", textOverflow: "ellipsis", verticalAlign: "middle" }}
        >
          {cell.userName}
        </Tag>
      </Tooltip>
    );
  }
  return <span aria-label="可預約" style={{ color: "#cbd5e1" }}>·</span>;
}

function AvailableLifts({ date, today, lifts }: { date: string; today: string; lifts: LiftSummary[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const go = (next: string) =>
    startTransition(() => router.push(next === today ? pathname : `${pathname}?date=${next}`, { scroll: false }));

  return (
    <Card
      variant="borderless"
      title={
        <Flex align="center" gap={8}>
          <CarOutlined style={{ color: "#16a34a" }} />
          <span>可預約的自走車</span>
        </Flex>
      }
      styles={{ header: { paddingBlock: 12 } }}
    >
      <Flex vertical gap={14}>
        <Flex align="center" gap={8} wrap>
          <DatePicker
            aria-label="篩選日期"
            allowClear={false}
            value={dayjs(date)}
            format="YYYY/MM/DD dd"
            onChange={(d) => d && go(d.format("YYYY-MM-DD"))}
            style={{ width: 160 }}
          />
          {date !== today && (
            <Button onClick={() => go(today)} disabled={pending}>
              今天
            </Button>
          )}
          <Typography.Text type="secondary" style={{ marginLeft: 4 }}>
            {date === today ? "今天" : formatDateLabel(date)}
            {lifts.length > 0 && ` 共 ${lifts.length} 台可預約`}
          </Typography.Text>
        </Flex>
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          {lifts.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="這一天沒有可預約的自走車" style={{ margin: "4px 0" }} />
          ) : (
            <Flex wrap gap={8}>
              {lifts.map((l) => (
                <Tag
                  key={l.id}
                  color="green"
                  variant="outlined"
                  style={{ marginInlineEnd: 0, padding: "4px 10px", fontSize: 14, borderRadius: 999 }}
                >
                  <Typography.Text strong style={{ color: "inherit" }}>
                    {l.code}
                  </Typography.Text>
                  <span style={{ marginLeft: 6, opacity: 0.8 }}>{l.name}</span>
                </Tag>
              ))}
            </Flex>
          )}
        </div>
      </Flex>
    </Card>
  );
}

export function BoardView({
  board,
  today,
  date,
  available,
}: {
  board: BoardData;
  /** 台灣時間的今天（YYYY-MM-DD），由伺服器傳入，避免瀏覽器時區不同 */
  today: string;
  /** 「可預約的自走車」篩選的日期 */
  date: string;
  available: LiftSummary[];
}) {
  const { token } = theme.useToken();
  const reservedToday = board.rows.filter((r) => r.cells[0]?.state === "reserved").length;

  const columns: TableColumnsType<Row> = [
    {
      title: "自走車",
      key: "lift",
      fixed: "left",
      width: 150,
      render: (_, { lift }) => (
        <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
          <Typography.Text strong ellipsis>
            {lift.code}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {lift.name}
          </Typography.Text>
        </Flex>
      ),
    },
    ...board.dates.map((d, i) => {
      const md = formatMonthDay(d);
      const weekday = weekdayOf(d);
      const weekend = weekday === "六" || weekday === "日";
      const isToday = i === 0;
      return {
        title: (
          <Flex vertical align="center" style={{ lineHeight: 1.25 }}>
            <span style={{ fontWeight: 600, color: isToday ? token.colorPrimary : undefined }}>{md}</span>
            <span style={{ fontSize: 12, fontWeight: 400, color: weekend ? "#dc2626" : token.colorTextSecondary }}>
              {isToday ? "今天" : `週${weekday}`}
            </span>
          </Flex>
        ),
        key: d,
        width: 96,
        align: "center" as const,
        onHeaderCell: () => ({ style: isToday ? { background: token.colorPrimaryBg } : {} }),
        onCell: () => ({ style: isToday ? { background: "#f5f8ff" } : {} }),
        render: (_: unknown, row: Row) => <CellView cell={row.cells[i]} />,
      };
    }),
  ];

  return (
    <Flex vertical gap={20}>
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          車況表
        </Typography.Title>
        <Typography.Text type="secondary">
          今天起 {board.dates.length - 1} 天每台自走車的預約狀況 · 今天已預約 {reservedToday} / {board.rows.length} 台
        </Typography.Text>
      </div>

      <AvailableLifts date={date} today={today} lifts={available} />

      <Card
        variant="borderless"
        title={
          <Flex align="center" gap={8}>
            <CalendarOutlined style={{ color: token.colorPrimary }} />
            <span>
              {formatDateLabel(board.dates[0])} – {formatDateLabel(board.dates[board.dates.length - 1])}
            </span>
          </Flex>
        }
        styles={{ header: { paddingBlock: 12 }, body: { padding: 0 } }}
      >
        {/* 圖例放在內容第一列：放在標題列右側時，窄螢幕會把標題擠掉 */}
        <Flex gap={16} wrap style={{ padding: "10px 16px", fontSize: 12, color: token.colorTextSecondary }}>
          <Flex align="center" gap={6}>
            <Tag color="blue" variant="filled" style={{ marginInlineEnd: 0 }}>
              名字
            </Tag>
            已被預約
          </Flex>
          <Flex align="center" gap={6}>
            <Tag icon={<ToolOutlined />} color="orange" variant="filled" style={{ marginInlineEnd: 0 }}>
              {LIFT_STATUS_LABEL.maintenance}
            </Tag>
          </Flex>
          <Flex align="center" gap={6}>
            <span style={{ color: "#cbd5e1" }}>·</span>
            {LIFT_STATUS_LABEL.available}
          </Flex>
        </Flex>
        <Table<Row>
          rowKey={(r) => r.lift.id}
          columns={columns}
          dataSource={board.rows}
          pagination={false}
          size="middle"
          bordered={false}
          scroll={{ x: 150 + 96 * board.dates.length }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="還沒有自走車">
                <Link href="/admin/lifts">
                  <Button type="primary">前往新增自走車</Button>
                </Link>
              </Empty>
            ),
          }}
        />
      </Card>
    </Flex>
  );
}
