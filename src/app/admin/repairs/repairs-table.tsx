"use client";

import { CheckOutlined, EnvironmentOutlined, ToolOutlined } from "@ant-design/icons";
import { App, Button, Card, Empty, Flex, Form, Modal, Select, Table, Tag, Typography, type TableColumnsType } from "antd";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { REPAIR_STATUS_LABEL, REPAIR_TEXT_MAX_LENGTH, type RepairStatus } from "@/reservation/types";
import { CardList, ListCard, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import { LIST_PAGE_SIZE } from "../card-list/paging";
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

function RepairStatusTag({ status }: { status: RepairStatus }) {
  return (
    <Tag color={status === "open" ? "red" : "success"} variant="filled">
      {REPAIR_STATUS_LABEL[status]}
    </Tag>
  );
}

/** 使用者和管理者填的長文字：保留換行，太長的字串也會折行 */
function LongText({ children }: { children: string }) {
  return <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{children}</span>;
}

/** 已處理的報修：處理說明、處理的人和時間 */
function Resolution({ repair }: { repair: RepairRow }) {
  return (
    <Flex vertical style={{ lineHeight: 1.4 }}>
      {repair.resolution ? <LongText>{repair.resolution}</LongText> : <Typography.Text type="secondary">（沒有處理說明）</Typography.Text>}
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {repair.resolverName} · {repair.resolvedAt}
      </Typography.Text>
    </Flex>
  );
}

/** 手機的報修卡片：第一行自走車和狀態標籤，往下是序號、報修人和時間、故障描述；待處理的可以直接按「標記已處理」 */
function RepairCard({ repair, onResolve }: { repair: RepairRow; onResolve: () => void }) {
  return (
    <ListCard title={<div className={cardStyles.cardTitle}>{repair.label}</div>} tag={<RepairStatusTag status={repair.status} />}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {repair.serialNumber}　{repair.liftName}
      </Typography.Text>
      {repair.reportedAtSite && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          報修時在{repair.reportedAtSite}
        </Typography.Text>
      )}
      <Typography.Text type="secondary">
        {repair.reporterName} · {repair.reportedAt}
      </Typography.Text>
      <LongText>{repair.description}</LongText>
      {repair.status === "open" ? (
        <Button block icon={<CheckOutlined />} onClick={onResolve} aria-label={`標記已處理：${repair.label}`} style={{ marginTop: 8 }}>
          標記已處理
        </Button>
      ) : (
        <div style={{ marginTop: 4, paddingTop: 8, borderTop: "1px solid #f0f0f0" }}>
          <Resolution repair={repair} />
        </div>
      )}
    </ListCard>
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
  // 表格和手機的卡片清單共用同一個頁碼；篩選改變時（包含按上一頁回來）回到第 1 頁
  const [page, setPage] = useState(1);
  const filterKey = `${status}/${site ?? "all"}`;
  const [pageFilterKey, setPageFilterKey] = useState(filterKey);
  if (pageFilterKey !== filterKey) {
    setPageFilterKey(filterKey);
    setPage(1);
  }

  const empty = (
    <Empty
      image={<ToolOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
      styles={{ image: { height: 48 } }}
      description={status === "open" ? "沒有待處理的報修" : "沒有符合條件的報修"}
    />
  );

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
      render: (d: string) => <LongText>{d}</LongText>,
    },
    {
      title: "狀態",
      dataIndex: "status",
      width: 90,
      render: (s: RepairStatus) => <RepairStatusTag status={s} />,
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
          <Resolution repair={r} />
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
          <ResponsiveList
            cards={
              <CardList
                items={repairs}
                page={page}
                onPageChange={setPage}
                empty={empty}
                renderCard={(r) => <RepairCard key={r.id} repair={r} onResolve={() => setResolving(r)} />}
              />
            }
            table={
              <Table<RepairRow>
                rowKey="id"
                columns={columns}
                dataSource={repairs}
                pagination={{ current: page, pageSize: LIST_PAGE_SIZE, hideOnSinglePage: true, showSizeChanger: false, onChange: setPage }}
                scroll={{ x: 900 }}
                locale={{ emptyText: empty }}
              />
            }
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
