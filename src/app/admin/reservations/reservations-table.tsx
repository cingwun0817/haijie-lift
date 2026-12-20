"use client";

import { EnvironmentOutlined, FileTextOutlined, PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Card, DatePicker, Empty, Flex, Modal, Select, Table, Tag, Typography, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { formatRangeLabel } from "@/lib/taipei-time";
import type { DateRange } from "@/reservation/types";
import { ManageReservation, ReserveForm, type ManagedReservation, type SiteOption, type UserOption } from "./reservation-dialogs";
import { compareByCreatedAt, compareByDateRange, type ReservationFilterValues, type ReservationRow } from "./reservation-rows";

export type { ReservationFilterValues, ReservationRow } from "./reservation-rows";


type Option<T> = { value: T; label: string };

/**
 * 篩選條件寫在網址上，重新整理或分享連結時保留。
 * 日期和預設範圍相同時從網址拿掉；不限日期時寫成空字串（沒有參數表示預設範圍）。
 */
function useFilterNavigation(filter: ReservationFilterValues, defaultRange: DateRange) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const go = (patch: Partial<ReservationFilterValues>) => {
    const next = { ...filter, ...patch };
    const params = new URLSearchParams();
    if (next.from !== defaultRange.from) params.set("from", next.from ?? "");
    if (next.to !== defaultRange.to) params.set("to", next.to ?? "");
    for (const key of ["site", "lift", "user"] as const) if (next[key] !== null) params.set(key, String(next[key]));
    const query = params.toString();
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  return { go, pending };
}

type Dialog = { kind: "reserve" } | { kind: "manage"; reservation: ManagedReservation };

export function ReservationsTable({
  rows,
  truncated,
  limit,
  filter,
  defaultRange,
  today,
  options,
  reserveUsers,
  reserveSites,
}: {
  rows: ReservationRow[];
  /** 符合條件的預約超過一次能列出的筆數 */
  truncated: boolean;
  limit: number;
  filter: ReservationFilterValues;
  /** 預設的日期範圍：今天到 14 天後 */
  defaultRange: DateRange;
  /** 台灣時間的今天，補登的預設日期 */
  today: string;
  options: {
    users: Option<number>[];
    lifts: (Option<number> & { siteId: number })[];
    sites: Option<number>[];
  };
  /** 補登時可以選的使用者（已啟用）和廠區（使用中） */
  reserveUsers: UserOption[];
  reserveSites: SiteOption[];
}) {
  const router = useRouter();
  const { go, pending } = useFilterNavigation(filter, defaultRange);
  const filtered =
    filter.from !== defaultRange.from ||
    filter.to !== defaultRange.to ||
    filter.site !== null ||
    filter.lift !== null ||
    filter.user !== null;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const open = (next: Dialog) => {
    setDialog(next);
    setDialogOpen(true);
    setOpenCount((n) => n + 1);
  };
  const done = () => {
    setDialogOpen(false);
    router.refresh();
  };
  // 處理後（取消、改派、補登）的段不在列表範圍內時，「顯示這段」換成看得到它們的篩選條件；換網址會重新讀取列表
  const reveal = (next: ReservationFilterValues) => {
    setDialogOpen(false);
    go(next);
  };
  // 選了廠區時，自走車選單只列出那個廠區的車
  const liftOptions = filter.site === null ? options.lifts : options.lifts.filter((l) => l.siteId === filter.site);

  const columns: TableColumnsType<ReservationRow> = [
    {
      title: "日期範圍",
      dataIndex: "date",
      width: 150,
      // 依開始日；只在由早到晚、由晚到早之間切換，不會回到不排序
      sorter: compareByDateRange,
      sortDirections: ["ascend", "descend", "ascend"],
      render: (_: string, r) => (
        <Flex vertical gap={2}>
          <span style={{ whiteSpace: "nowrap" }}>{formatRangeLabel({ from: r.date, to: r.endDate })}</span>
          {/* 有日子被取消或提早結束釋出時，另外寫出還有效的日子 */}
          {r.activeFrom && r.activeTo && (r.activeFrom !== r.date || r.activeTo !== r.endDate) && (
            <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
              有效：{formatRangeLabel({ from: r.activeFrom, to: r.activeTo })}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      title: "有效天數",
      dataIndex: "activeDays",
      width: 90,
      align: "right",
      render: (n: number) => `${n} 天`,
    },
    {
      title: "自走車",
      key: "lift",
      width: 180,
      render: (_, r) => (
        <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
          <Typography.Text strong ellipsis>
            {r.liftLabel}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {r.liftSerialNumber}　{r.liftName}
          </Typography.Text>
        </Flex>
      ),
    },
    { title: "預約人", dataIndex: "userName", width: 120 },
    {
      title: "建立時間",
      dataIndex: "createdAtLabel",
      width: 140,
      // 預設由新到舊
      sorter: compareByCreatedAt,
      defaultSortOrder: "descend",
      sortDirections: ["descend", "ascend", "descend"],
      render: (label: string) => <span style={{ whiteSpace: "nowrap" }}>{label}</span>,
    },
    {
      title: "備註",
      dataIndex: "note",
      render: (n: string) =>
        n ? (
          <Flex gap={6} align="baseline">
            <FileTextOutlined style={{ color: "#94a3b8" }} />
            <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n}</span>
          </Flex>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: "狀態",
      key: "status",
      width: 170,
      render: (_, r) => (
        <Flex vertical gap={2}>
          <Tag color={r.statusColor} style={{ marginInlineEnd: 0, width: "fit-content" }}>
            {r.statusLabel}
          </Tag>
          {(r.status !== "cancelled" || r.cancelledByName) && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {r.status === "cancelled" ? `由 ${r.cancelledByName} 取消` : `由 ${r.createdByName} 建立`}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 120,
      render: (_, r) =>
        r.status !== "cancelled" && r.activeFrom && r.activeTo ? (
          <Button
            size="small"
            onClick={() =>
              open({
                kind: "manage",
                reservation: {
                  id: r.id,
                  date: r.date,
                  endDate: r.endDate,
                  activeFrom: r.activeFrom!,
                  activeTo: r.activeTo!,
                  liftId: r.liftId,
                  liftLabel: `${r.liftLabel}（${r.liftName}）`,
                  userName: r.userName,
                  note: r.note,
                },
              })
            }
          >
            取消／改派
          </Button>
        ) : null,
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            預約管理
          </Typography.Title>
          <Typography.Text type="secondary">所有預約，包含已取消的；可以補登任何日期，也可以取消或改派</Typography.Text>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => open({ kind: "reserve" })}>
          補登預約
        </Button>
      </Flex>

      <Flex gap={8} wrap>
        <DatePicker.RangePicker
          aria-label="篩選日期範圍"
          allowEmpty={[true, true]}
          value={[filter.from ? dayjs(filter.from) : null, filter.to ? dayjs(filter.to) : null]}
          onChange={(range) =>
            go({ from: range?.[0]?.format("YYYY-MM-DD") ?? null, to: range?.[1]?.format("YYYY-MM-DD") ?? null })
          }
          placeholder={["不限", "不限"]}
          style={{ width: 260 }}
        />
        <Select<number>
          aria-label="篩選廠區"
          placeholder="全部廠區"
          allowClear
          prefix={<EnvironmentOutlined style={{ color: "#94a3b8" }} />}
          value={filter.site ?? undefined}
          onChange={(v) => {
            const site = v ?? null;
            // 換廠區時，不屬於新廠區的自走車條件一併拿掉
            const keepLift = site === null || options.lifts.some((l) => l.value === filter.lift && l.siteId === site);
            go({ site, lift: keepLift ? filter.lift : null });
          }}
          options={options.sites}
          style={{ width: 160 }}
        />
        <Select<number>
          aria-label="篩選自走車"
          placeholder="全部自走車"
          allowClear
          showSearch={{ optionFilterProp: "label" }}
          value={filter.lift ?? undefined}
          onChange={(v) => go({ lift: v ?? null })}
          options={liftOptions}
          style={{ width: 170 }}
        />
        <Select<number>
          aria-label="篩選使用者"
          placeholder="全部使用者"
          allowClear
          showSearch={{ optionFilterProp: "label" }}
          value={filter.user ?? undefined}
          onChange={(v) => go({ user: v ?? null })}
          options={options.users}
          style={{ width: 160 }}
        />
        {filtered && (
          <Button onClick={() => go({ from: defaultRange.from, to: defaultRange.to, site: null, lift: null, user: null })}>
            清除篩選
          </Button>
        )}
      </Flex>

      {truncated && (
        <Alert
          type="info"
          showIcon
          title={`符合條件的預約超過 ${limit} 筆，只列出最新建立的 ${limit} 筆；請縮小日期範圍或加上其他條件。`}
        />
      )}

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          <Table<ReservationRow>
            // 改篩選條件後排序和分頁回到預設；排序只重排已載入的資料，不記在網址上
            key={JSON.stringify(filter)}
            rowKey="id"
            columns={columns}
            dataSource={rows}
            pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }}
            scroll={{ x: 1040 }}
            // 已取消的預約淡一點，一眼分得出來
            onRow={(r) => (r.status === "cancelled" ? { style: { opacity: 0.6 } } : {})}
            locale={{
              emptyText: (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filtered ? "沒有符合條件的預約" : "這段期間還沒有預約"} />
              ),
            }}
          />
        </div>
      </Card>

      <Modal
        title={dialog?.kind === "manage" ? `預約：${formatRangeLabel({ from: dialog.reservation.date, to: dialog.reservation.endDate })} ${dialog.reservation.liftLabel}` : "補登預約"}
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
      >
        {dialog?.kind === "reserve" && (
          <ReserveForm
            key={openCount}
            // 正在篩選某個廠區時，預設那個廠區
            initial={{ date: today, siteId: filter.site !== null && reserveSites.some((s) => s.id === filter.site) ? filter.site : undefined }}
            users={reserveUsers}
            sites={reserveSites}
            list={{ filter, onReveal: reveal }}
            onCancel={() => setDialogOpen(false)}
            onDone={done}
          />
        )}
        {dialog?.kind === "manage" && (
          <ManageReservation
            key={openCount}
            reservation={dialog.reservation}
            list={{ filter, onReveal: reveal }}
            onClose={() => setDialogOpen(false)}
            onDone={done}
          />
        )}
      </Modal>
    </Flex>
  );
}
