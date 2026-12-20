"use client";

import { CheckOutlined, EnvironmentOutlined, ToolOutlined } from "@ant-design/icons";
import { App, Button, Card, Empty, Flex, Form, Modal, Select, Table, Tag, Typography, type TableColumnsType } from "antd";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { REPAIR_STATUS_LABEL, REPAIR_TEXT_MAX_LENGTH, type RepairStatus } from "@/reservation/types";
import { CountedTextArea } from "../counted-text-area";
import { resolveRepairAction } from "./actions";

/** 列表的一列：只放畫面用得到的欄位，時間已經轉成台灣時間的文字 */
export type RepairRow = {
  id: number;
  /** 這台車現在的廠區＋車號（見 repairLiftLabel） */
  label: string;
  /** 車子換過廠區時，報修當時的廠區；沒換過時是 null */
  reportedAtSite: string | null;
  serialNumber: string;
  liftName: string;
  reporterName: string;
  description: string;
  status: RepairStatus;
  reportedAt: string;
  resolution: string;
  resolverName: string | null;
  resolvedAt: string | null;
};

export type StatusFilter = RepairStatus | "all";

type SiteSummary = { id: number; name: string };

/** 改變網址上的篩選條件；值和預設值相同時從網址拿掉 */
function useFilterNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const go = (key: "status" | "site", value: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value === null) params.delete(key);
    else params.set(key, value);
    const query = params.toString();
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  return { go, pending };
}

function ResolveForm({ repair, onCancel, onSaved }: { repair: RepairRow; onCancel: () => void; onSaved: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ resolution: string }>();
  const [pending, startTransition] = useTransition();

  const submit = ({ resolution }: { resolution: string }) =>
    startTransition(async () => {
      const result = await resolveRepairAction(repair.id, { resolution: resolution ?? "" });
      if (!result.ok) {
        if (result.error.code === "invalid_input") form.setFields([{ name: "resolution", errors: [result.error.message] }]);
        else message.error(result.error.message);
        return;
      }
      message.success("已標記為已處理");
      onSaved();
    });

  return (
    <Form form={form} layout="vertical" initialValues={{ resolution: "" }} onFinish={submit} disabled={pending} style={{ marginTop: 16 }}>
      <Typography.Paragraph type="secondary" style={{ whiteSpace: "pre-wrap" }}>
        {repair.reporterName} 回報：{repair.description}
      </Typography.Paragraph>
      <Form.Item name="resolution" label="處理說明（選填）" extra="不會通知報修的人；自走車的狀態也不會改變，要設成維修中請到「自走車」頁面。">
        <CountedTextArea rows={3} maxLength={REPAIR_TEXT_MAX_LENGTH} placeholder="例如 已更換電池" autoFocus />
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending}>
          標記為已處理
        </Button>
      </Flex>
    </Form>
  );
}

export function RepairsTable({
  repairs,
  status,
  site,
  sites,
}: {
  repairs: RepairRow[];
  status: StatusFilter;
  /** 篩選的廠區；null 是全部 */
  site: number | null;
  sites: SiteSummary[];
}) {
  const router = useRouter();
  const { go, pending } = useFilterNavigation();
  const [resolving, setResolving] = useState<RepairRow | null>(null);

  const columns: TableColumnsType<RepairRow> = [
    {
      title: "報修時間",
      dataIndex: "reportedAt",
      width: 150,
      render: (at: string) => <span style={{ whiteSpace: "nowrap" }}>{at}</span>,
    },
    {
      title: "自走車",
      key: "lift",
      width: 160,
      render: (_, r) => (
        <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
          <Typography.Text strong ellipsis>
            {r.label}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {r.serialNumber}　{r.liftName}
          </Typography.Text>
          {r.reportedAtSite && (
            <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
              報修時在{r.reportedAtSite}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    { title: "報修人", dataIndex: "reporterName", width: 110, ellipsis: true },
    {
      title: "故障描述",
      dataIndex: "description",
      render: (d: string) => <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{d}</span>,
    },
    {
      title: "狀態",
      dataIndex: "status",
      width: 90,
      render: (s: RepairStatus) => (
        <Tag color={s === "open" ? "red" : "success"} variant="filled">
          {REPAIR_STATUS_LABEL[s]}
        </Tag>
      ),
    },
    {
      title: "處理",
      key: "resolution",
      width: 220,
      render: (_, r) =>
        r.status === "open" ? (
          <Button size="small" icon={<CheckOutlined />} onClick={() => setResolving(r)}>
            標記已處理
          </Button>
        ) : (
          <Flex vertical style={{ lineHeight: 1.4 }}>
            {r.resolution ? (
              <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{r.resolution}</span>
            ) : (
              <Typography.Text type="secondary">（沒有處理說明）</Typography.Text>
            )}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {r.resolverName} · {r.resolvedAt}
            </Typography.Text>
          </Flex>
        ),
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            報修
          </Typography.Title>
          <Typography.Text type="secondary">使用者在聊天室回報的故障；報修不會改變自走車的狀態</Typography.Text>
        </div>
        <Flex gap={8} wrap>
          <Select<StatusFilter>
            aria-label="篩選狀態"
            value={status}
            onChange={(v) => go("status", v === "open" ? null : v)}
            loading={pending}
            options={[
              { value: "open", label: REPAIR_STATUS_LABEL.open },
              { value: "resolved", label: REPAIR_STATUS_LABEL.resolved },
              { value: "all", label: "全部狀態" },
            ]}
            style={{ width: 130 }}
          />
          <Select<number | "all">
            aria-label="篩選廠區"
            value={site ?? "all"}
            onChange={(v) => go("site", v === "all" ? null : String(v))}
            loading={pending}
            prefix={<EnvironmentOutlined style={{ color: "#94a3b8" }} />}
            options={[{ value: "all", label: "全部廠區" }, ...sites.map((s) => ({ value: s.id, label: s.name }))]}
            style={{ width: 200 }}
          />
        </Flex>
      </Flex>

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          <Table<RepairRow>
            rowKey="id"
            columns={columns}
            dataSource={repairs}
            pagination={{ pageSize: 20, hideOnSinglePage: true }}
            scroll={{ x: 900 }}
            locale={{
              emptyText: (
                <Empty
                  image={<ToolOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
                  styles={{ image: { height: 48 } }}
                  description={status === "open" ? "沒有待處理的報修" : "沒有符合條件的報修"}
                />
              ),
            }}
          />
        </div>
      </Card>

      <Modal
        title={resolving ? `處理報修：${resolving.label}` : ""}
        open={resolving !== null}
        onCancel={() => setResolving(null)}
        footer={null}
        destroyOnHidden
      >
        {resolving && (
          <ResolveForm
            key={resolving.id}
            repair={resolving}
            onCancel={() => setResolving(null)}
            onSaved={() => {
              setResolving(null);
              router.refresh();
            }}
          />
        )}
      </Modal>
    </Flex>
  );
}
