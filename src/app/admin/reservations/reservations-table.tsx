"use client";

import { EnvironmentOutlined, FileTextOutlined, PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Flex, Modal, Select, Table, Tag, Typography, type TableColumnType } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { formatShortRangeLabel } from "@/lib/taipei-time";
import { DateRangePicker } from "../../date-pickers";
import { LineNotificationText, manageModalProps, ManageReservation, ReassignmentText, ReserveForm, type ManagedReservation, type SiteOption, type UserOption } from "./reservation-dialogs";
import { CardList, ListCard, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import {
  activeRangeNote,
  cardOrder,
  compareByCreatedAt,
  compareByDateRange,
  EMPTY_RESERVATION_FILTER,
  isReservationFiltered,
  manageTarget,
  reservationFilterQuery,
  statusByline,
  type ReservationFilterValues,
  type ReservationRow,
} from "./reservation-rows";
import { RESERVATION_COLUMN_WIDTH, RESERVATION_TABLE_COLUMNS, RESERVATION_TABLE_SCROLL_X, type ReservationColumnKey } from "./table-layout";
import styles from "./reservations.module.css";

export type { ReservationFilterValues, ReservationRow } from "./reservation-rows";

function StatusTag({ row }: { row: ReservationRow }) {
  return (
    <Tag color={row.statusColor} style={{ marginInlineEnd: 0, width: "fit-content" }}>
      {row.statusLabel}
    </Tag>
  );
}

/** 一段日期的文字；欄寬放不下時只在兩個日期之間換行，不會把一個日期拆成兩行 */
function WrappableRange({ label }: { label: string }) {
  const [from, to] = label.split("–");
  return (
    <span>
      <span style={{ whiteSpace: "nowrap" }}>{to ? `${from}–` : from}</span>
      {to && (
        <>
          <wbr />
          <span style={{ whiteSpace: "nowrap" }}>{to}</span>
        </>
      )}
    </span>
  );
}

/** 表格的備註：最多兩行，截斷時滑過顯示全文（含原本的換行）；放得下時不顯示提示 */
function NoteCell({ note }: { note: string }) {
  return (
    <Flex gap={6} align="baseline">
      <FileTextOutlined style={{ color: "#94a3b8" }} />
      <Typography.Paragraph
        ellipsis={{ rows: 2, tooltip: { title: <span style={{ whiteSpace: "pre-wrap" }}>{note}</span> } }}
        style={{ margin: 0, minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
      >
        {note}
      </Typography.Paragraph>
    </Flex>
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
function ReservationCard({ row, today, onManage }: { row: ReservationRow; today: string; onManage: (() => void) | null }) {
  const active = activeRangeNote(row, today);
  const byline = statusByline(row);
  return (
    <div className={row.status === "cancelled" ? styles.cancelled : undefined}>
      <ListCard
        title={<div className={cardStyles.cardTitle}>{formatShortRangeLabel({ from: row.date, to: row.endDate }, today)}</div>}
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
        {row.reassignment && <ReassignmentText reassignment={row.reassignment} />}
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
 * 只寫入有設定的條件，沒有參數表示不限。
 */
function useFilterNavigation(filter: ReservationFilterValues) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const go = (patch: Partial<ReservationFilterValues>) => {
    const query = reservationFilterQuery({ ...filter, ...patch });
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
  /** 台灣時間的今天：補登的預設日期，也用來判斷日期要不要加年份 */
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
  const { go, pending } = useFilterNavigation(filter);
  const filtered = isReservationFiltered(filter);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // 補登、取消、改派處理中和有通知結果的完成畫面時鎖住，見 manageModalProps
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
  const empty = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filtered ? "沒有符合條件的預約" : "還沒有預約"} />;
  // 選了廠區時，自走車選單只列出那個廠區的車
  const liftOptions = filter.site === null ? options.lifts : options.lifts.filter((l) => l.siteId === filter.site);

  // 每一欄的內容；寬度和順序在 table-layout
  const columnByKey: Record<ReservationColumnKey, TableColumnType<ReservationRow>> = {
    date: {
      title: "日期範圍",
      dataIndex: "date",
      // 依開始日；只在由早到晚、由晚到早之間切換，不會回到不排序
      sorter: compareByDateRange,
      sortDirections: ["ascend", "descend", "ascend"],
      render: (_: string, r) => {
        const active = activeRangeNote(r, today);
        return (
          <Flex vertical gap={2}>
            <WrappableRange label={formatShortRangeLabel({ from: r.date, to: r.endDate }, today)} />
            {/* 有日子被取消或提早結束釋出時，另外寫出還有效的日子 */}
            {active && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                <WrappableRange label={active} />
              </Typography.Text>
            )}
          </Flex>
        );
      },
    },
    activeDays: {
      title: "有效天數",
      dataIndex: "activeDays",
      align: "right",
      render: (n: number) => `${n} 天`,
    },
    lift: {
      title: "自走車",
      render: (_, r) => (
        <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
          <Typography.Text strong ellipsis>
            {r.liftLabel}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {r.liftSerialNumber}　{r.liftName}
          </Typography.Text>
          {r.reassignment && <ReassignmentText reassignment={r.reassignment} />}
        </Flex>
      ),
    },
    userName: { title: "預約人", dataIndex: "userName" },
    createdAt: {
      title: "建立時間",
      dataIndex: "createdAtLabel",
      // 預設由新到舊
      sorter: compareByCreatedAt,
      defaultSortOrder: "descend",
      sortDirections: ["descend", "ascend", "descend"],
    },
    note: {
      title: "備註",
      dataIndex: "note",
      render: (n: string) => (n ? <NoteCell note={n} /> : <Typography.Text type="secondary">—</Typography.Text>),
    },
    status: {
      title: "狀態",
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
    actions: {
      title: "操作",
      // 內容區比表格窄（小於 1440px 的螢幕）時要左右捲動；操作欄固定在右邊，不用捲動就按得到
      fixed: "right",
      render: (_, r) => {
        const onManage = manageHandler(r);
        return onManage ? (
          <Button size="small" onClick={onManage}>
            取消／改派
          </Button>
        ) : null;
      },
    },
  };
  const columns = RESERVATION_TABLE_COLUMNS.map((key) => ({
    ...columnByKey[key],
    key,
    // 備註是彈性欄，不設寬度：內容區比 scroll.x 寬時，多出來的寬度都給它
    width: key === "note" ? undefined : RESERVATION_COLUMN_WIDTH[key],
  }));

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
            <Button className={styles.clear} onClick={() => go(EMPTY_RESERVATION_FILTER)}>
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
                renderCard={(r) => <ReservationCard key={r.id} row={r} today={today} onManage={manageHandler(r)} />}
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
                scroll={{ x: RESERVATION_TABLE_SCROLL_X }}
                // 已取消的預約淡一點，一眼分得出來
                onRow={(r) => (r.status === "cancelled" ? { style: { opacity: 0.6 } } : {})}
                locale={{ emptyText: empty }}
              />
            }
          />
        </div>
      </Card>

      <Modal
        title={dialog?.kind === "manage" ? `預約：${formatShortRangeLabel({ from: dialog.reservation.date, to: dialog.reservation.endDate }, today)} ${dialog.reservation.liftLabel}` : "補登預約"}
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
        {...manageModalProps(dialogLocked)}
      >
        {dialog?.kind === "reserve" && (
          <ReserveForm
            key={openCount}
            today={today}
            // 正在篩選某個廠區時，預設那個廠區
            initial={{ date: today, siteId: filter.site !== null && reserveSites.some((s) => s.id === filter.site) ? filter.site : undefined }}
            users={reserveUsers}
            sites={reserveSites}
            list={{ filter, onReveal: reveal }}
            viewerUserId={viewerUserId}
            onLockChange={setDialogLocked}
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
