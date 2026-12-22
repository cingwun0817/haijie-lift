"use client";

import { DownloadOutlined, EnvironmentOutlined, FilterOutlined, HistoryOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Flex, Select, Table, Tag, Typography, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CHANNEL_LABEL, type ActorRole, type AuditAction, type Channel } from "@/reservation/types";
import { DateRangePicker } from "../../date-pickers";
import { CardList, ListCard, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import { filterToggleLabel, type AuditFilterValues, type AuditRow } from "./audit-log-rows";
import styles from "./audit-log.module.css";

export type { AuditFilterValues, AuditRow } from "./audit-log-rows";

type Option<T> = { value: T; label: string };

const ROLE_COLOR: Record<ActorRole, string> = {
  user: "default",
  manager: "blue",
  super_manager: "purple",
  system_admin: "gold",
};

const EMPTY_FILTER: AuditFilterValues = {
  from: null,
  to: null,
  user: null,
  lift: null,
  site: null,
  action: null,
  role: null,
  channel: null,
};

/** 篩選條件的網址參數；操作紀錄頁和下載 CSV 共用 */
function searchOf(filter: AuditFilterValues): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) if (value !== null) params.set(key, String(value));
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** 篩選條件寫在網址上，重新整理或分享連結時保留 */
function useFilterNavigation(filter: AuditFilterValues) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const go = (patch: Partial<AuditFilterValues>) => {
    startTransition(() => router.push(`${pathname}${searchOf({ ...filter, ...patch })}`, { scroll: false }));
  };
  return { go, pending };
}

/** 操作者的角色和管道標籤；系統管理員的名字就是角色，不再重複。表格和卡片共用 */
function ActorTags({ row }: { row: AuditRow }) {
  return (
    <Flex gap={4} wrap>
      {!row.isSystemAdmin && (
        <Tag color={ROLE_COLOR[row.actorRole]} style={{ marginInlineEnd: 0 }}>
          {row.actorRoleLabel}
        </Tag>
      )}
      <Tag color={row.channel === "chat" ? "green" : "geekblue"} variant="outlined" style={{ marginInlineEnd: 0 }}>
        {row.channelLabel}
      </Tag>
    </Flex>
  );
}

/** 手機的操作紀錄卡片（#144）：第一行動作和時間，往下是操作者（含角色、管道）、對象，有內容才顯示內容 */
function AuditCard({ row }: { row: AuditRow }) {
  return (
    <ListCard
      title={<div className={cardStyles.cardTitle}>{row.actionLabel}</div>}
      tag={
        <Typography.Text type="secondary" className={styles.cardTime}>
          {row.occurredAt}
        </Typography.Text>
      }
    >
      <Flex gap={6} align="center" wrap>
        <Typography.Text strong={!row.isSystemAdmin}>{row.actorName}</Typography.Text>
        <ActorTags row={row} />
      </Flex>
      <div className={styles.cardTarget}>{row.targetLabel}</div>
      {row.detail && <div className={styles.cardDetail}>{row.detail}</div>}
    </ListCard>
  );
}

export function AuditLogTable({
  rows,
  truncated,
  limit,
  filter,
  options,
}: {
  rows: AuditRow[];
  /** 符合條件的紀錄超過一次能列出的筆數 */
  truncated: boolean;
  /** 一次最多列出的筆數 */
  limit: number;
  filter: AuditFilterValues;
  options: {
    users: Option<number>[];
    lifts: Option<number>[];
    sites: Option<number>[];
    actions: Option<AuditAction>[];
    roles: Option<ActorRole>[];
  };
}) {
  const { go, pending } = useFilterNavigation(filter);
  const filtered = Object.values(filter).some((v) => v !== null);
  // 手機上日期範圍以外的篩選收在「篩選」按鈕裡，按了才展開；桌機一律顯示
  const [moreOpen, setMoreOpen] = useState(false);
  // 手機的卡片清單自己分頁；改篩選條件後回到第 1 頁（跟表格一樣）
  const filterKey = JSON.stringify(filter);
  const [cardPage, setCardPage] = useState(1);
  const [cardPageFilter, setCardPageFilter] = useState(filterKey);
  if (cardPageFilter !== filterKey) {
    setCardPageFilter(filterKey);
    setCardPage(1);
  }
  // 沒有紀錄時的提示；表格和卡片清單共用
  const empty = (
    <Empty
      image={<HistoryOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
      styles={{ image: { height: 48 } }}
      description={filtered ? "沒有符合條件的操作紀錄" : "還沒有操作紀錄"}
    />
  );

  const columns: TableColumnsType<AuditRow> = [
    {
      title: "時間",
      dataIndex: "occurredAt",
      width: 150,
      render: (at: string) => <span style={{ whiteSpace: "nowrap" }}>{at}</span>,
    },
    {
      title: "操作者",
      key: "actor",
      width: 200,
      render: (_, r) => (
        <Flex vertical gap={4} style={{ minWidth: 0 }}>
          <Typography.Text strong={!r.isSystemAdmin} ellipsis>
            {r.actorName}
          </Typography.Text>
          <ActorTags row={r} />
        </Flex>
      ),
    },
    { title: "動作", dataIndex: "actionLabel", width: 130, render: (a: string) => <Typography.Text strong>{a}</Typography.Text> },
    { title: "對象", dataIndex: "targetLabel", width: 260, render: (t: string) => <span style={{ wordBreak: "break-word" }}>{t}</span> },
    {
      title: "內容",
      dataIndex: "detail",
      render: (d: string) =>
        d ? <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{d}</span> : <Typography.Text type="secondary">—</Typography.Text>,
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex justify="space-between" align="flex-end" gap={12} wrap>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            操作紀錄
          </Typography.Title>
          <Typography.Text type="secondary">紀錄只能查看，不能修改</Typography.Text>
        </div>
        {/* 依目前的篩選條件下載符合的全部紀錄（不受一次列出的筆數限制）；下載本身也會留下一筆操作紀錄 */}
        <Button icon={<DownloadOutlined />} href={`/admin/audit-log/export${searchOf(filter)}`} download>
          下載 CSV
        </Button>
      </Flex>

      {/* 手機：第一行日期範圍和「篩選」按鈕，其他篩選按了才展開；桌機：全部排成整齊的格子（#144） */}
      <div className={styles.filters}>
        <div className={styles.primary}>
          <DateRangePicker
            aria-label="篩選日期範圍"
            allowEmpty={[true, true]}
            value={[filter.from ? dayjs(filter.from) : null, filter.to ? dayjs(filter.to) : null]}
            onChange={(range) =>
              go({ from: range?.[0]?.format("YYYY-MM-DD") ?? null, to: range?.[1]?.format("YYYY-MM-DD") ?? null })
            }
            placeholder={["開始日期", "結束日期"]}
            className={styles.range}
          />
          <Button
            className={styles.toggle}
            icon={<FilterOutlined />}
            aria-expanded={moreOpen}
            aria-controls="audit-log-more-filters"
            onClick={() => setMoreOpen((v) => !v)}
          >
            {filterToggleLabel(filter)}
          </Button>
        </div>
        <div id="audit-log-more-filters" className={moreOpen ? `${styles.more} ${styles.open}` : styles.more}>
          <Select<number>
            aria-label="篩選使用者"
            placeholder="全部使用者"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            value={filter.user ?? undefined}
            onChange={(v) => go({ user: v ?? null })}
            options={options.users}
            className={styles.select}
          />
          <Select<number>
            aria-label="篩選自走車"
            placeholder="全部自走車"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            value={filter.lift ?? undefined}
            onChange={(v) => go({ lift: v ?? null })}
            options={options.lifts}
            className={styles.select}
          />
          <Select<number>
            aria-label="篩選廠區"
            placeholder="全部廠區"
            allowClear
            prefix={<EnvironmentOutlined style={{ color: "#94a3b8" }} />}
            value={filter.site ?? undefined}
            onChange={(v) => go({ site: v ?? null })}
            options={options.sites}
            className={styles.select}
          />
          <Select<AuditAction>
            aria-label="篩選動作"
            placeholder="全部動作"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            value={filter.action ?? undefined}
            onChange={(v) => go({ action: v ?? null })}
            options={options.actions}
            className={styles.select}
          />
          <Select<ActorRole>
            aria-label="篩選角色"
            placeholder="全部角色"
            allowClear
            value={filter.role ?? undefined}
            onChange={(v) => go({ role: v ?? null })}
            options={options.roles}
            className={styles.select}
          />
          <Select<Channel>
            aria-label="篩選操作管道"
            placeholder="全部管道"
            allowClear
            value={filter.channel ?? undefined}
            onChange={(v) => go({ channel: v ?? null })}
            options={[
              { value: "chat", label: CHANNEL_LABEL.chat },
              { value: "platform", label: CHANNEL_LABEL.platform },
            ]}
            className={styles.select}
          />
          {filtered && (
            <Button className={styles.clear} onClick={() => go(EMPTY_FILTER)}>
              清除篩選
            </Button>
          )}
        </div>
      </div>

      {truncated && (
        <Alert
          type="info"
          showIcon
          title={`符合條件的紀錄超過 ${limit} 筆，只列出最新的 ${limit} 筆；要看更早的紀錄請縮小日期範圍或加上其他條件。`}
        />
      )}

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          <ResponsiveList
            cards={
              <CardList
                items={rows}
                page={cardPage}
                onPageChange={setCardPage}
                empty={empty}
                renderCard={(r) => <AuditCard key={r.id} row={r} />}
              />
            }
            table={
              <Table<AuditRow>
                // 改篩選條件後分頁回到第 1 頁；篩選來自網址，瀏覽器的上一頁、下一頁也算
                key={filterKey}
                rowKey="id"
                columns={columns}
                dataSource={rows}
                pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
                scroll={{ x: 960 }}
                locale={{ emptyText: empty }}
              />
            }
          />
        </div>
      </Card>
    </Flex>
  );
}
