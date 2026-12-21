"use client";

import { EnvironmentOutlined, FileTextOutlined, PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Flex, Modal, Popover, Select, Table, Tag, Typography, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { formatRangeLabel } from "@/lib/taipei-time";
import type { DateRange } from "@/reservation/types";
import { DateRangePicker } from "../../date-pickers";
import { LineNotificationText, manageModalProps, ManageReservation, ReserveForm, type ManagedReservation, type SiteOption, type UserOption } from "./reservation-dialogs";
import { CardList, ListCard, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import {
  activeRangeNote,
  cardOrder,
  compareByCreatedAt,
  compareByDateRange,
  manageTarget,
  type ReservationFilterValues,
  type ReservationRow,
} from "./reservation-rows";
import styles from "./reservations.module.css";

export type { ReservationFilterValues, ReservationRow } from "./reservation-rows";

function StatusTag({ row }: { row: ReservationRow }) {
  return (
    <Tag color={row.statusColor} style={{ marginInlineEnd: 0, width: "fit-content" }}>
      {row.statusLabel}
    </Tag>
  );
}

/** 狀態下面的小字：誰建立的，已取消時是誰取消的 */
function statusByline(row: ReservationRow): string | null {
  if (row.status === "cancelled") return row.cancelledByName ? `由 ${row.cancelledByName} 取消` : null;
  return `由 ${row.createdByName} 建立`;
}

/** 車號下方的改派狀況（#174）；點文字（或用鍵盤）展開每一次改派，沒有改派過時不顯示 */
function ReassignmentText({ row }: { row: ReservationRow }) {
  const [open, setOpen] = useState(false);
  if (!row.reassignment) return null;
  const { lines, steps } = row.reassignment;
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      title="改派經過"
      content={
        <ol className={styles.reassignments}>
          {steps.map((s) => (
            <li key={s.id}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {s.atLabel}　由 {s.actorName} 改派
              </Typography.Text>
              <div>
                {s.daysLabel}
                {s.movedOut && <Typography.Text type="secondary">　改派出去</Typography.Text>}
              </div>
              <div>
                {s.fromLabel} → {s.toLabel}
              </div>
            </li>
          ))}
        </ol>
      }
    >
      {/* 原生按鈕：Enter、空白鍵打開和關閉；Esc 由 Popover 關閉 */}
      <button
        type="button"
        className={styles.reassignment}
        aria-expanded={open}
      >
        {lines.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </button>
    </Popover>
  );
}

function CardField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <Typography.Text type="secondary">{label}</Typography.Text>
      {children}
    </div>
  );
}

/**
 * 手機的預約卡片（#141）：第一行日期範圍和狀態標籤，往下是最近一次的 LINE 通知（有紀錄時，#170）、有效的日子（跟整段不同時）、自走車、改派狀況（改派過時，#174）、預約人、
 * 有效天數、建立時間，有備註才顯示備註；還有有效日子的預約最下面直接有「取消／改派」。已取消的整張淡一點。
 */
function ReservationCard({ row, onManage }: { row: ReservationRow; onManage: (() => void) | null }) {
  const active = activeRangeNote(row);
  const byline = statusByline(row);
  return (
    <div className={row.status === "cancelled" ? styles.cancelled : undefined}>
      <ListCard
        title={<div className={cardStyles.cardTitle}>{formatRangeLabel({ from: row.date, to: row.endDate })}</div>}
        tag={<StatusTag row={row} />}
        more={null}
      >
        {row.lineNotification && <LineNotificationText notification={row.lineNotification} fontSize={12} />}
        {active && <Typography.Text type="secondary">{active}</Typography.Text>}
        <CardField label="自走車">
          <span>
            <Typography.Text strong>{row.liftLabel}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              　{row.liftSerialNumber}　{row.liftName}
            </Typography.Text>
          </span>
        </CardField>
        <ReassignmentText row={row} />
        <CardField label="預約人">{row.userName}</CardField>
        <CardField label="有效天數">{row.activeDays} 天</CardField>
        <CardField label="建立時間">
          <span>
            {row.createdAtLabel}
            {byline && <Typography.Text type="secondary">　{byline}</Typography.Text>}
          </span>
        </CardField>
        {row.note && <div className={cardStyles.note}>{row.note}</div>}
        {onManage && (
          <div className={styles.cardActions}>
            <Button size="small" onClick={onManage}>
              取消／改派
            </Button>
          </div>
        )}
      </ListCard>
    </div>
  );
}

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
  viewerUserId,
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
  /** 登入者的使用者 id；系統管理員是 null */
  viewerUserId: number | null;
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
  // 取消、改派處理中和完成畫面時鎖住，見 manageModalProps
  const [dialogLocked, setDialogLocked] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const open = (next: Dialog) => {
    setDialog(next);
    setDialogOpen(true);
    setDialogLocked(false);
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
  // 「取消／改派」：已取消的預約沒有這個操作；表格和卡片共用
  const manageHandler = (r: ReservationRow) => {
    const reservation = manageTarget(r);
    return reservation ? () => open({ kind: "manage", reservation }) : null;
  };
  // 手機的卡片清單自己分頁；改篩選條件後回到第 1 頁（跟表格一樣）
  const filterKey = JSON.stringify(filter);
  const [cardPage, setCardPage] = useState(1);
  const [cardPageFilter, setCardPageFilter] = useState(filterKey);
  if (cardPageFilter !== filterKey) {
    setCardPageFilter(filterKey);
    setCardPage(1);
  }
  // 沒有預約時的提示；表格和卡片清單共用
  const empty = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filtered ? "沒有符合條件的預約" : "這段期間還沒有預約"} />;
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
          {activeRangeNote(r) && (
            <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
              {activeRangeNote(r)}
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
          <ReassignmentText row={r} />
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
          <StatusTag row={r} />
          {statusByline(r) && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {statusByline(r)}
            </Typography.Text>
          )}
          {r.lineNotification && <LineNotificationText notification={r.lineNotification} fontSize={12} />}
        </Flex>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 120,
      render: (_, r) => {
        const onManage = manageHandler(r);
        return onManage ? (
          <Button size="small" onClick={onManage}>
            取消／改派
          </Button>
        ) : null;
      },
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            預約管理
          </Typography.Title>
          <Typography.Text type="secondary">含已取消的預約</Typography.Text>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => open({ kind: "reserve" })}>
          補登預約
        </Button>
      </Flex>

      <div className={styles.filters}>
        {/* 手機上第一行日期範圍和清除篩選，第二行三個下拉；桌機排成一行 */}
        <div className={styles.filterRow}>
          <DateRangePicker
            aria-label="篩選日期範圍"
            allowEmpty={[true, true]}
            value={[filter.from ? dayjs(filter.from) : null, filter.to ? dayjs(filter.to) : null]}
            onChange={(range) =>
              go({ from: range?.[0]?.format("YYYY-MM-DD") ?? null, to: range?.[1]?.format("YYYY-MM-DD") ?? null })
            }
            placeholder={["不限", "不限"]}
            className={styles.range}
          />
          {filtered && (
            <Button className={styles.clear} onClick={() => go({ from: defaultRange.from, to: defaultRange.to, site: null, lift: null, user: null })}>
              清除篩選
            </Button>
          )}
        </div>
        <div className={styles.filterRow}>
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
            className={styles.site}
          />
          <Select<number>
            aria-label="篩選自走車"
            placeholder="全部自走車"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            value={filter.lift ?? undefined}
            onChange={(v) => go({ lift: v ?? null })}
            options={liftOptions}
            className={styles.lift}
          />
          <Select<number>
            aria-label="篩選使用者"
            placeholder="全部使用者"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            value={filter.user ?? undefined}
            onChange={(v) => go({ user: v ?? null })}
            options={options.users}
            className={styles.user}
          />
        </div>
      </div>

      {truncated && (
        <Alert
          type="info"
          showIcon
          title={`符合條件的預約超過 ${limit} 筆，只列出最新建立的 ${limit} 筆；請縮小日期範圍或加上其他條件。`}
        />
      )}

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          <ResponsiveList
            cards={
              <CardList
                items={cardOrder(rows)}
                page={cardPage}
                onPageChange={setCardPage}
                empty={empty}
                renderCard={(r) => <ReservationCard key={r.id} row={r} onManage={manageHandler(r)} />}
              />
            }
            table={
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
                locale={{ emptyText: empty }}
              />
            }
          />
        </div>
      </Card>

      <Modal
        title={dialog?.kind === "manage" ? `預約：${formatRangeLabel({ from: dialog.reservation.date, to: dialog.reservation.endDate })} ${dialog.reservation.liftLabel}` : "補登預約"}
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
        {...manageModalProps(dialogLocked)}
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
            today={today}
            viewerUserId={viewerUserId}
            list={{ filter, onReveal: reveal }}
            onLockChange={setDialogLocked}
            onClose={() => setDialogOpen(false)}
            onDone={done}
          />
        )}
      </Modal>
    </Flex>
  );
}
