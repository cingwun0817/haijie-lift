"use client";

import { LeftOutlined, RightOutlined, RollbackOutlined, ThunderboltOutlined, WarningFilled } from "@ant-design/icons";
import { App, Button, Card, DatePicker, Empty, Flex, Form, Input, Modal, Table, Tag, Typography, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  UNCHARGED_MONTHLY_LIMIT,
  UNCHARGED_REVOKE_REASON_MAX_LENGTH,
  UNCHARGED_VIOLATION_STATUS_LABEL,
  type UnchargedMonthCount,
  type UnchargedViolationStatus,
} from "@/reservation/types";
import { revokeUnchargedAction } from "./actions";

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
  /** 撤銷的人、時間（台灣時間的文字）和原因；還沒撤銷時是 null */
  revokerName: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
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

/** 撤銷違規的表單：原因必填；撤銷不能復原 */
function RevokeForm({ violation, onCancel, onSaved }: { violation: ViolationRow; onCancel: () => void; onSaved: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ reason: string }>();
  const [pending, startTransition] = useTransition();

  const submit = ({ reason }: { reason: string }) =>
    startTransition(async () => {
      const result = await revokeUnchargedAction(violation.id, { reason: reason ?? "" });
      if (!result.ok) {
        if (result.error.code === "invalid_input") form.setFields([{ name: "reason", errors: [result.error.message] }]);
        else message.error(result.error.message);
        return;
      }
      if (result.notified) message.success(`已撤銷，已通知 ${violation.userName}`);
      else message.warning(`已撤銷，但通知 ${violation.userName} 失敗`);
      onSaved();
    });

  return (
    <Form form={form} layout="vertical" initialValues={{ reason: "" }} onFinish={submit} disabled={pending} style={{ marginTop: 16 }}>
      <Typography.Paragraph type="secondary">
        {violation.usageDateLabel}使用的 {violation.lift}，記給 {violation.userName}（回報人：{violation.reporterName}）。
      </Typography.Paragraph>
      <Form.Item
        name="reason"
        label="撤銷原因"
        rules={[{ required: true, whitespace: true, message: "請填寫撤銷的原因" }]}
        extra="撤銷後不算進違規次數，會推播通知當事人。撤銷不能復原；撤銷錯了請在聊天室重新回報。"
      >
        <Input.TextArea rows={3} maxLength={UNCHARGED_REVOKE_REASON_MAX_LENGTH} showCount placeholder="例如 記錯車了" autoFocus />
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" danger htmlType="submit" loading={pending}>
          撤銷違規
        </Button>
      </Flex>
    </Form>
  );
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
  const [revoking, setRevoking] = useState<ViolationRow | null>(null);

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
    {
      title: "撤銷",
      key: "revoke",
      width: 220,
      render: (_, r) =>
        r.status === "active" ? (
          <Button size="small" icon={<RollbackOutlined />} onClick={() => setRevoking(r)}>
            撤銷
          </Button>
        ) : (
          <Flex vertical style={{ lineHeight: 1.4 }}>
            <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{r.revokeReason}</span>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {r.revokerName} · {r.revokedAt}
            </Typography.Text>
          </Flex>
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
            工務人員在聊天室回報的未充電違規；違規算在使用日所在的月份，每人當月達 {UNCHARGED_MONTHLY_LIMIT} 次以上會標出來；已撤銷的不算進次數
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
              scroll={{ x: 1040 }}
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

      <Modal
        title={revoking ? `撤銷未充電違規：${revoking.lift}` : ""}
        open={revoking !== null}
        onCancel={() => setRevoking(null)}
        footer={null}
        destroyOnHidden
      >
        {revoking && (
          <RevokeForm
            key={revoking.id}
            violation={revoking}
            onCancel={() => setRevoking(null)}
            onSaved={() => {
              setRevoking(null);
              router.refresh();
            }}
          />
        )}
      </Modal>
    </Flex>
  );
}
