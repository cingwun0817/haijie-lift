"use client";

import {
  CalendarOutlined,
  CarOutlined,
  EnvironmentOutlined,
  FileTextOutlined,
  InfoCircleOutlined,
  LeftOutlined,
  RightOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  Button,
  Card,
  Empty,
  Flex,
  Modal,
  Popover,
  Select,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
  type TableColumnsType,
} from "antd";
import dayjs from "dayjs";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { addDaysToDate, formatDateLabel, formatMonthDay, formatShortRangeLabel, weekdayOf } from "@/lib/taipei-time";
import { LIFT_DISPLAY_STATUS_LABEL, liftCodeLabel, liftSerialLabel, type BoardCellState } from "@/reservation/types";
import { SingleDatePicker } from "../date-pickers";
import { blockedCellLabel, boardTitle, cellDialogTitle, isBlocked, reservedElsewhereLabel, reservedTodayCount, withSiteHeaders, type BlockedState, type BoardTableRow } from "./board-rows";
import { manageModalProps, ManageReservation, ReserveForm, type UserOption } from "./reservations/reservation-dialogs";
import { liftCodeAndName, type LineNotificationLabel, type ReassignmentLabel } from "./reservations/reservation-rows";
import styles from "./board.module.css";

/** 有待處理報修的車，在車況表上的標示 */
const REPAIR_REPORTED_LABEL = "已有人報修";

/** 不能預約的格子的淡色底和字色；圖例用同一組顏色 */
const BLOCKED_STYLE: Record<BlockedState, { background: string; color: string }> = {
  maintenance: { background: "#ffedd5", color: "#c2410c" },
  pending_check: { background: "#e2e8f0", color: "#475569" },
};

/** code 是車號，沒有車號（進場檢查中）時是 null；車況表上舊廠區和已除役的列，車號和廠區是預約當時的，出廠序號一律是車子現在的 */
type LiftSummary = { id: number; code: string | null; serialNumber: string; name: string; siteId: number; siteName: string };
type SiteSummary = { id: number; name: string };
type Cell = {
  date: string;
  state: BoardCellState;
  /** 可以補登／可以取消、改派；由車況表查詢決定 */
  canReserve: boolean;
  canManage: boolean;
  /** 當天的預約記在別的廠區時，是那個廠區的名稱 */
  elsewhereSiteName: string | null;
  /** 有預約時是預約的 id 和它的開始日、結束日 */
  reservationId: number | null;
  reservationStart: string | null;
  reservationEnd: string | null;
  /** 預約有效的日子 */
  activeFrom: string | null;
  activeTo: string | null;
  /** 預約人 */
  userId: number | null;
  userName: string | null;
  /** 預約人目前的電話和工種（顯示用的文字）；沒有填時是 null */
  userPhone: string | null;
  userTrade: string | null;
  /** 預約的備註；沒有時是空字串 */
  note: string;
  /** 預約最近一次的 LINE 通知；沒有紀錄時是 null */
  lineNotification: LineNotificationLabel | null;
  /** 預約的改派狀況和經過，只在管理對話框顯示，格子上不標示；沒有改派過時是 null */
  reassignment: ReassignmentLabel | null;
};
/** 一台車在一個廠區；current：是不是車子現在的廠區。retired：車子已除役，整排只能看。openRepairs：這台車的待處理報修件數，舊廠區和已除役的列是 0 */
type Row = { lift: LiftSummary; current: boolean; retired: boolean; openRepairs: number; cells: Cell[] };

/** lastStart：開始日最晚可以選到哪一天；hasNext：還能不能往後翻 */
export type BoardData = { dates: string[]; lastStart: string; hasNext: boolean; rows: Row[] };

type TableRow = BoardTableRow<Row>;

/** 改變網址上的篩選條件（date 是「可預約的自走車」的日期，boardFrom 是車況表的開始日，兩者互不影響）；值和預設值相同時從網址拿掉 */
function useFilterNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const go = (key: "date" | "site" | "boardFrom", value: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value === null) params.delete(key);
    else params.set(key, value);
    const query = params.toString();
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  return { go, pending };
}

/** 點格子開啟的對話框：空格子補登，有預約的格子取消或改派 */
type CellDialog = { kind: "reserve"; lift: LiftSummary; date: string } | { kind: "manage"; lift: LiftSummary; cell: Cell };

/** 能補登或能管理的格子包成按鈕，其餘的格子只顯示內容、不能點；blockedLabel 是這一格要寫的字（不寫時是 null） */
function CellButton({
  cell,
  today,
  blockedLabel,
  label,
  onClick,
}: {
  cell: Cell;
  today: string;
  blockedLabel: string | null;
  label: string;
  onClick: () => void;
}) {
  if (isBlocked(cell.state)) return <BlockedCell state={cell.state} label={blockedLabel} />;
  if (!cell.canReserve && !cell.canManage) return <CellView cell={cell} today={today} />;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      style={{ all: "unset", cursor: "pointer", display: "inline-block", minWidth: 32, minHeight: 22, textAlign: "center" }}
    >
      <CellView cell={cell} today={today} />
    </button>
  );
}

/** 不能預約的格子：底色由表格的格子（onCell）上，這裡只寫字；不寫字的格子留給報讀軟體的說明 */
function BlockedCell({ state, label }: { state: BlockedState; label: string | null }) {
  if (label === null) return <span role="img" aria-label={LIFT_DISPLAY_STATUS_LABEL[state]} />;
  const text = <span style={{ fontSize: 12, whiteSpace: "nowrap", color: BLOCKED_STYLE[state].color }}>{label}</span>;
  return state === "pending_check" ? <Tooltip title="還沒有車號，進場檢查完填上車號後才能預約">{text}</Tooltip> : text;
}

/** 某一天的日期；不是今年的加上年份，往前翻到去年時才分得出來。today 是台灣時間的今天 */
function dayLabel(date: string, today: string): string {
  return formatShortRangeLabel({ from: date, to: date }, today);
}

/** today 是台灣時間的今天；不是今年的日期加上年份 */
function CellView({ cell, today }: { cell: Cell; today: string }) {
  if (cell.state === "reserved") {
    return (
      <Tooltip
        title={
          <>
            <div>
              {dayLabel(cell.date, today)} 由 {cell.userName} 預約
            </div>
            {cell.activeFrom && cell.activeTo && cell.activeFrom !== cell.activeTo && (
              <div>這段預約：{formatShortRangeLabel({ from: cell.activeFrom, to: cell.activeTo }, today)}</div>
            )}
            <div>電話：{cell.userPhone ?? "未填"}</div>
            <div>工種：{cell.userTrade ?? "未填"}</div>
            {cell.note && <div style={{ overflowWrap: "anywhere" }}>備註：{cell.note}</div>}
          </>
        }
      >
        <Tag
          color="blue"
          variant="filled"
          // 有備註的預約加上圖示，滑過去看內容
          icon={cell.note ? <FileTextOutlined aria-label="有備註" /> : undefined}
          style={{ marginInlineEnd: 0, maxWidth: 84, overflow: "hidden", textOverflow: "ellipsis", verticalAlign: "middle" }}
        >
          {cell.userName}
        </Tag>
      </Tooltip>
    );
  }
  if (cell.state === "reserved_elsewhere") {
    const text = reservedElsewhereLabel(cell.elsewhereSiteName ?? "");
    return (
      <Tooltip title={text}>
        <Typography.Text type="secondary" ellipsis style={{ fontSize: 12, maxWidth: 84, verticalAlign: "middle" }}>
          {text}
        </Typography.Text>
      </Tooltip>
    );
  }
  if (cell.state === "empty") return <span role="img" aria-label="不能補登" />;
  return <span aria-label="可預約" style={{ color: "#cbd5e1" }}>·</span>;
}

function AvailableLifts({ date, today, lifts }: { date: string; today: string; lifts: LiftSummary[] }) {
  const nav = useFilterNavigation();
  const pending = nav.pending;
  const go = (next: string) => nav.go("date", next === today ? null : next);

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
          <SingleDatePicker
            aria-label="篩選日期"
            allowClear={false}
            value={dayjs(date)}
            format="YYYY/MM/DD dd"
            onChange={(d) => d && go(d.format("YYYY-MM-DD"))}
            style={{ width: 160 }}
          />
          {/* 一直顯示（看今天時停用），切換日期時後面的文字才不會位移 */}
          <Button onClick={() => go(today)} disabled={pending || date === today}>
            今天
          </Button>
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
                  // 名稱太長時在標籤裡換行，手機上整頁才不會被撐寬（手機看不到 title，所以不截斷）。
                  // 標籤單行高約 32px：圓角 18px 在單行時仍是膠囊形，換行時不會切到文字
                  style={{
                    marginInlineEnd: 0,
                    padding: "4px 10px",
                    fontSize: 14,
                    borderRadius: 18,
                    maxWidth: "100%",
                    whiteSpace: "normal",
                    overflowWrap: "anywhere",
                  }}
                >
                  <Typography.Text strong style={{ color: "inherit" }}>
                    {liftSerialLabel(l.siteName, l.serialNumber)}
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

/** 車況表的日期選擇器和「上一段／今天／下一段」：從目前這一段前後移一段的天數，過去沒有限制。手機上只顯示圖示，所以要有 aria-label */
function PageNav({
  start,
  days,
  today,
  lastStart,
  hasNext,
}: {
  /** 目前這一段的開始日 */
  start: string;
  /** 一段有幾天 */
  days: number;
  today: string;
  lastStart: string;
  hasNext: boolean;
}) {
  const { go, pending } = useFilterNavigation();
  const to = (next: string) => go("boardFrom", next === today ? null : next);
  return (
    <Flex gap={8} wrap justify="flex-end" className={styles.pageNav}>
      <SingleDatePicker
        aria-label="車況表開始日"
        allowClear={false}
        value={dayjs(start)}
        maxDate={dayjs(lastStart)}
        format="YYYY/MM/DD"
        onChange={(d) => d && to(d.format("YYYY-MM-DD"))}
        style={{ width: 140 }}
      />
      <Button aria-label="上一段" icon={<LeftOutlined />} disabled={pending} onClick={() => to(addDaysToDate(start, -days))}>
        <span className={styles.navText}>上一段</span>
      </Button>
      {/* 一直顯示（已經從今天起時停用），翻頁時其他按鈕才不會位移 */}
      <Button disabled={start === today || pending} onClick={() => to(today)}>
        今天
      </Button>
      <Button aria-label="下一段" disabled={!hasNext || pending} onClick={() => to(addDaysToDate(start, days))}>
        <span className={styles.navText}>下一段 </span>
        <RightOutlined />
      </Button>
    </Flex>
  );
}

function LegendItem({ background, label }: { background: string; label: string }) {
  return (
    <span className={styles.legendItem}>
      <span className={styles.swatch} style={{ background }} />
      {label}
    </span>
  );
}

/** 圖例：手機上只留三種底色，排成一行；其餘的說明和操作方式收在 ⓘ 裡，點一下顯示（手機沒有滑過） */
function Legend() {
  const { token } = theme.useToken();
  return (
    <div className={styles.legend} data-board-legend style={{ color: token.colorTextSecondary }}>
      <LegendItem background={token.blue1} label="已預約" />
      <LegendItem background={BLOCKED_STYLE.maintenance.background} label={LIFT_DISPLAY_STATUS_LABEL.maintenance} />
      <LegendItem background={BLOCKED_STYLE.pending_check.background} label={LIFT_DISPLAY_STATUS_LABEL.pending_check} />
      <span className={`${styles.legendItem} ${styles.legendExtra}`}>
        <span style={{ color: "#cbd5e1" }}>·</span>
        {LIFT_DISPLAY_STATUS_LABEL.available}
      </span>
      <Popover
        trigger="click"
        placement="bottomRight"
        content={
          <Flex vertical gap={4} style={{ maxWidth: 260, fontSize: 13 }}>
            <div>點空格子（·）補登一段日期。</div>
            <div>點預約可以整段或其中幾天取消、改派。</div>
            <div>空白的格子不能補登：車子現在不能預約、已除役，或這一列是車子以前的廠區。</div>
            <div>換過廠區的車，過去的預約列在當時的廠區；現在的廠區那一列寫「在某廠已預約」。</div>
            <div>「{LIFT_DISPLAY_STATUS_LABEL.retired}」的車只在過去的日子有預約時列出，整排只能看。</div>
            <div>有底色的日子（{LIFT_DISPLAY_STATUS_LABEL.maintenance}、{LIFT_DISPLAY_STATUS_LABEL.pending_check}）不能預約。</div>
            <div>「{REPAIR_REPORTED_LABEL}」是有待處理報修的車，仍可預約。</div>
          </Flex>
        }
      >
        <Button type="text" size="small" icon={<InfoCircleOutlined />} aria-label="車況表說明" style={{ color: "#94a3b8" }} />
      </Popover>
    </div>
  );
}

function SiteFilter({ site, sites }: { site: number | null; sites: SiteSummary[] }) {
  const { go, pending } = useFilterNavigation();
  return (
    <Select<number | "all">
      aria-label="篩選廠區"
      value={site ?? "all"}
      onChange={(v) => go("site", v === "all" ? null : String(v))}
      loading={pending}
      prefix={<EnvironmentOutlined style={{ color: "#94a3b8" }} />}
      options={[{ value: "all", label: "全部廠區" }, ...sites.map((s) => ({ value: s.id, label: s.name }))]}
      style={{ width: 200 }}
    />
  );
}

export function BoardView({
  board,
  today,
  viewerUserId,
  date,
  site,
  sites,
  users,
  available,
}: {
  board: BoardData;
  /** 台灣時間的今天（YYYY-MM-DD），由伺服器傳入，避免瀏覽器時區不同 */
  today: string;
  /** 登入者的使用者 id；系統管理員是 null */
  viewerUserId: number | null;
  /** 「可預約的自走車」篩選的日期 */
  date: string;
  /** 篩選的廠區；null 是全部 */
  site: number | null;
  /** 可以篩選的廠區 */
  sites: SiteSummary[];
  /** 補登時可以選的使用者：已啟用的人 */
  users: UserOption[];
  available: LiftSummary[];
}) {
  const { token } = theme.useToken();
  const router = useRouter();
  const [dialog, setDialog] = useState<CellDialog | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // 補登、取消、改派處理中和有通知結果的完成畫面時鎖住，見 manageModalProps
  const [dialogLocked, setDialogLocked] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const open = (next: CellDialog) => {
    setDialog(next);
    setDialogOpen(true);
    setDialogLocked(false);
    setOpenCount((n) => n + 1);
  };
  const done = () => {
    setDialogOpen(false);
    router.refresh();
  };
  const todayIndex = board.dates.indexOf(today);
  const reservedToday = reservedTodayCount(board.rows, todayIndex);
  const rows = withSiteHeaders(board.rows);
  const groupStyle = { background: token.colorFillQuaternary, paddingBlock: 6 };

  const columns: TableColumnsType<TableRow> = [
    {
      title: "自走車",
      key: "lift",
      fixed: "left",
      width: "var(--board-lift-width)",
      onCell: (row) => (row.kind === "site" ? { style: groupStyle } : {}),
      render: (_, row) =>
        row.kind === "site" ? (
          <Flex align="center" gap={6} className={styles.siteRow}>
            <EnvironmentOutlined style={{ color: token.colorPrimary }} />
            <Typography.Text strong>{row.siteName}</Typography.Text>
            {row.count > 0 && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {row.count} 台
              </Typography.Text>
            )}
          </Flex>
        ) : (
          <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
            {/* 標題是車子現在的出廠序號；手機上序號太長、放不下標示時，標示換到下一行 */}
            <Flex align="center" gap={4} className={styles.liftHeading}>
              <Typography.Text strong ellipsis className={styles.liftLabel}>
                {row.lift.serialNumber}
              </Typography.Text>
              {row.retired && (
                <Tag variant="filled" style={{ marginInlineEnd: 0, flexShrink: 0, fontSize: 11 }}>
                  {LIFT_DISPLAY_STATUS_LABEL.retired}
                </Tag>
              )}
            </Flex>
            <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
              {/* 手機上隱藏車號，只留車名 */}
              <span className={styles.liftCode}>{liftCodeLabel(row.lift.code)}　</span>
              {row.lift.name}
            </Typography.Text>
            {row.openRepairs > 0 && (
              <Link href={`/admin/repairs?site=${row.lift.siteId}`} style={{ width: "fit-content" }}>
                <Tooltip title={`待處理報修 ${row.openRepairs} 件`}>
                  <Tag
                    icon={<WarningOutlined />}
                    color="red"
                    variant="filled"
                    className={styles.repairTag}
                    style={{ marginInlineEnd: 0, marginTop: 2, fontSize: 11 }}
                  >
                    {REPAIR_REPORTED_LABEL}
                  </Tag>
                </Tooltip>
              </Link>
            )}
          </Flex>
        ),
    },
    ...board.dates.map((d, i) => {
      const md = formatMonthDay(d);
      const weekday = weekdayOf(d);
      const weekend = weekday === "六" || weekday === "日";
      const isToday = d === today;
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
        onCell: (row: TableRow) => {
          if (row.kind === "site") return { style: groupStyle };
          const { state } = row.cells[i];
          if (isBlocked(state)) return { style: { background: BLOCKED_STYLE[state].background } };
          return { style: isToday ? { background: "#f5f8ff" } : {} };
        },
        render: (_: unknown, row: TableRow) => {
          if (row.kind !== "lift") return null;
          const cell = row.cells[i];
          const label = liftSerialLabel(row.lift.siteName, row.lift.serialNumber);
          return (
            <CellButton
              cell={cell}
              today={today}
              blockedLabel={blockedCellLabel(row.cells.map((c) => c.state), i)}
              label={cell.canManage ? `管理 ${dayLabel(d, today)} ${label} 的預約` : `補登 ${dayLabel(d, today)} ${label}`}
              onClick={() =>
                open(cell.canManage ? { kind: "manage", lift: row.lift, cell } : { kind: "reserve", lift: row.lift, date: d })
              }
            />
          );
        },
      };
    }),
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            車況表
          </Typography.Title>
          {/* 這一段不含今天時放空白字元，保留一行的高度，翻頁時下面的「下一段」按鈕才不會位移 */}
          <Typography.Text type="secondary">
            {reservedToday === null ? "\u00a0" : `今天已預約 ${reservedToday.reserved} / ${reservedToday.total} 台`}
          </Typography.Text>
        </div>
        <SiteFilter site={site} sites={sites} />
      </Flex>

      <AvailableLifts date={date} today={today} lifts={available} />

      <Card
        variant="borderless"
        className={styles.board}
        classNames={{ header: styles.header, title: styles.title, extra: styles.extra }}
        title={
          <Flex align="center" gap={8}>
            <CalendarOutlined style={{ color: token.colorPrimary }} />
            <span>
              {boardTitle(board.dates, today)}
            </span>
          </Flex>
        }
        extra={<PageNav start={board.dates[0]} days={board.dates.length} today={today} lastStart={board.lastStart} hasNext={board.hasNext} />}
        styles={{ header: { paddingBlock: 12 }, body: { padding: 0 } }}
      >
        {/* 圖例放在內容第一列：放在標題列右側時，窄螢幕會把標題擠掉 */}
        <Legend />
        <Table<TableRow>
          rowKey="key"
          columns={columns}
          dataSource={rows}
          pagination={false}
          size="middle"
          bordered={false}
          scroll={{ x: `calc(var(--board-lift-width) + ${96 * board.dates.length}px)` }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={site === null ? "還沒有自走車" : "這個廠區還沒有自走車"}
              >
                <Link href="/admin/lifts">
                  <Button type="primary">前往新增自走車</Button>
                </Link>
              </Empty>
            ),
          }}
        />
      </Card>

      <Modal
        title={
          dialog &&
          cellDialogTitle(dialog.kind, dialog.kind === "reserve" ? dialog.date : dialog.cell.date, dialog.lift, today)
        }
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
        {...manageModalProps(dialogLocked)}
      >
        {dialog?.kind === "reserve" && (
          <ReserveForm
            key={openCount}
            initial={{ date: dialog.date, siteId: dialog.lift.siteId, liftId: dialog.lift.id }}
            fixed={{
              liftLabel: liftSerialLabel(dialog.lift.siteName, dialog.lift.serialNumber),
              liftDetail: liftCodeAndName(dialog.lift.code, dialog.lift.name),
            }}
            today={today}
            users={users}
            sites={sites}
            viewerUserId={viewerUserId}
            onLockChange={setDialogLocked}
            onCancel={() => setDialogOpen(false)}
            onDone={done}
          />
        )}
        {dialog?.kind === "manage" && dialog.cell.reservationId !== null && (
          <ManageReservation
            key={openCount}
            reservation={{
              id: dialog.cell.reservationId,
              date: dialog.cell.reservationStart ?? dialog.cell.date,
              endDate: dialog.cell.reservationEnd ?? dialog.cell.date,
              activeFrom: dialog.cell.activeFrom ?? dialog.cell.date,
              activeTo: dialog.cell.activeTo ?? dialog.cell.date,
              liftId: dialog.lift.id,
              liftLabel: liftSerialLabel(dialog.lift.siteName, dialog.lift.serialNumber),
              liftDetail: liftCodeAndName(dialog.lift.code, dialog.lift.name),
              userId: dialog.cell.userId ?? 0,
              userName: dialog.cell.userName ?? "",
              note: dialog.cell.note,
              lineNotification: dialog.cell.lineNotification,
              reassignment: dialog.cell.reassignment,
            }}
            today={today}
            viewerUserId={viewerUserId}
            clickedDate={dialog.cell.date}
            onLockChange={setDialogLocked}
            onClose={() => setDialogOpen(false)}
            onDone={done}
          />
        )}
      </Modal>
    </Flex>
  );
}
