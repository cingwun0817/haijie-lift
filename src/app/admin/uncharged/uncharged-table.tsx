"use client";

import { CheckCircleOutlined, LeftOutlined, RightOutlined, RollbackOutlined, ThunderboltOutlined, WarningFilled } from "@ant-design/icons";
import { App, Button, Card, DatePicker, Empty, Flex, Form, Input, Modal, Table, Tag, Typography, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  UNCHARGED_FINE_TEXT_MAX_LENGTH,
  UNCHARGED_MONTHLY_LIMIT,
  UNCHARGED_REVOKE_REASON_MAX_LENGTH,
  UNCHARGED_VIOLATION_STATUS_LABEL,
  type UnchargedMonthCount,
  type UnchargedViolationStatus,
} from "@/reservation/types";
import { CountedTextArea } from "../counted-text-area";
import { cancelFineReceivedAction, markFineReceivedAction, revokeUnchargedAction } from "./actions";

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

/** 每人次數的一列；罰款收訖的標記時間已經轉成台灣時間的文字 */
export type CountRow = Omit<UnchargedMonthCount, "fine"> & {
  fine: { id: number; markedAt: string; markerName: string; note: string } | null;
};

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
        <CountedTextArea rows={3} maxLength={UNCHARGED_REVOKE_REASON_MAX_LENGTH} placeholder="例如 記錯車了" autoFocus />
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

/** 標記罰款收訖的表單：備註選填，不記金額 */
function MarkFineForm({ row, month, onCancel, onSaved }: { row: CountRow; month: string; onCancel: () => void; onSaved: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ note: string }>();
  const [pending, startTransition] = useTransition();

  const submit = ({ note }: { note: string }) =>
    startTransition(async () => {
      const result = await markFineReceivedAction(row.userId, month, { note: note ?? "" });
      if (!result.ok) {
        if (result.error.code === "invalid_input") form.setFields([{ name: "note", errors: [result.error.message] }]);
        else message.error(result.error.message);
        return;
      }
      if (result.notified) message.success(`已標記收訖，已通知 ${row.userName}`);
      else message.warning(`已標記收訖，但通知 ${row.userName} 失敗`);
      onSaved();
    });

  return (
    <Form form={form} layout="vertical" initialValues={{ note: "" }} onFinish={submit} disabled={pending} style={{ marginTop: 16 }}>
      <Typography.Paragraph type="secondary">
        {row.userName} {monthLabel(month)}的違規 {row.count} 次。只記錄罰款已經收到，不記金額；標記後會推播通知當事人。
      </Typography.Paragraph>
      <Form.Item name="note" label="備註（選填）">
        <Input.TextArea rows={3} maxLength={UNCHARGED_FINE_TEXT_MAX_LENGTH} showCount placeholder="例如 現金交給陳經理" autoFocus />
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending}>
          標記收訖
        </Button>
      </Flex>
    </Form>
  );
}

/** 取消罰款收訖的表單：原因必填；取消後可以重新標記 */
function CancelFineForm({ row, month, onCancel, onSaved }: { row: CountRow; month: string; onCancel: () => void; onSaved: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ reason: string }>();
  const [pending, startTransition] = useTransition();

  const submit = ({ reason }: { reason: string }) =>
    startTransition(async () => {
      const result = await cancelFineReceivedAction(row.fine!.id, { reason: reason ?? "" });
      if (!result.ok) {
        if (result.error.code === "invalid_input") form.setFields([{ name: "reason", errors: [result.error.message] }]);
        else message.error(result.error.message);
        return;
      }
      message.success("已取消收訖標記");
      onSaved();
    });

  return (
    <Form form={form} layout="vertical" initialValues={{ reason: "" }} onFinish={submit} disabled={pending} style={{ marginTop: 16 }}>
      <Typography.Paragraph type="secondary">
        {row.userName} {monthLabel(month)}的罰款收訖（{row.fine?.markerName} · {row.fine?.markedAt}）。
      </Typography.Paragraph>
      <Form.Item
        name="reason"
        label="取消原因"
        rules={[{ required: true, whitespace: true, message: "請填寫取消的原因" }]}
        extra="取消後可以重新標記。取消不會推播給當事人。"
      >
        <CountedTextArea rows={3} maxLength={UNCHARGED_FINE_TEXT_MAX_LENGTH} placeholder="例如 按錯人了" autoFocus />
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>返回</Button>
        <Button type="primary" danger htmlType="submit" loading={pending}>
          取消標記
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
  const [fineEdit, setFineEdit] = useState<{ row: CountRow; mode: "mark" | "cancel" } | null>(null);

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
    {
      title: "罰款收訖",
      key: "fine",
      width: 300,
      render: (_, c) =>
        c.fine ? (
          <Flex justify="space-between" align="flex-start" gap={8}>
            <Flex vertical style={{ lineHeight: 1.4, minWidth: 0 }}>
              <Flex align="center" gap={6} wrap>
                <Tag color="green" variant="filled" icon={<CheckCircleOutlined />}>
                  已收訖
                </Tag>
                {!c.reachedLimit && <Typography.Text type="warning">{`次數已不到 ${UNCHARGED_MONTHLY_LIMIT} 次`}</Typography.Text>}
              </Flex>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {c.fine.markerName} · {c.fine.markedAt}
              </Typography.Text>
              {c.fine.note && <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12 }}>{`備註：${c.fine.note}`}</span>}
            </Flex>
            <Button size="small" onClick={() => setFineEdit({ row: c, mode: "cancel" })}>
              取消標記
            </Button>
          </Flex>
        ) : c.reachedLimit ? (
          <Button size="small" type="primary" ghost icon={<CheckCircleOutlined />} onClick={() => setFineEdit({ row: c, mode: "mark" })}>
            標記收訖
          </Button>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        {/* 說明文字可以縮短換行，工具列才會留在右邊；窄螢幕縮到 280px 以下時工具列才換到下一行 */}
        <div style={{ flex: "1 1 0", minWidth: 280 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            未充電違規
          </Typography.Title>
          <Typography.Text type="secondary">
            工務人員在聊天室回報的未充電違規；違規算在使用日所在的月份，每人當月達 {UNCHARGED_MONTHLY_LIMIT} 次以上會標出來，可以標記罰款收訖；已撤銷的不算進次數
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
          {/* 一直顯示（本月時停用），工具列寬度才不會隨月份變，切換月份時不會換行跑版 */}
          <Button onClick={() => go(thisMonth)} disabled={pending || month === thisMonth}>
            本月
          </Button>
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
              scroll={{ x: 640 }}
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
        title={fineEdit ? `${fineEdit.mode === "mark" ? "標記罰款收訖" : "取消罰款收訖"}：${fineEdit.row.userName}` : ""}
        open={fineEdit !== null}
        onCancel={() => setFineEdit(null)}
        footer={null}
        destroyOnHidden
      >
        {fineEdit &&
          (fineEdit.mode === "mark" ? (
            <MarkFineForm
              key={`mark-${fineEdit.row.userId}`}
              row={fineEdit.row}
              month={month}
              onCancel={() => setFineEdit(null)}
              onSaved={() => {
                setFineEdit(null);
                router.refresh();
              }}
            />
          ) : (
            <CancelFineForm
              key={`cancel-${fineEdit.row.fine?.id}`}
              row={fineEdit.row}
              month={month}
              onCancel={() => setFineEdit(null)}
              onSaved={() => {
                setFineEdit(null);
                router.refresh();
              }}
            />
          ))}
      </Modal>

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
