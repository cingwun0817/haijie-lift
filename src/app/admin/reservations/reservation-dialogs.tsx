"use client";

import { SwapOutlined } from "@ant-design/icons";
import { Alert, App, Button, Descriptions, Divider, Flex, Form, Input, Popconfirm, Popover, Select, Typography, type ModalProps } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useState, useTransition } from "react";
import { formatShortRangeLabel } from "@/lib/taipei-time";
import { RESERVATION_NOTE_MAX_LENGTH, type DateRange } from "@/reservation/types";
import { DateRangePicker } from "../../date-pickers";
import { liftOptionLabel } from "../lifts/lift-rows";
import { FieldHint, formItemHint } from "../field-hint";
import { MANAGE_DAYS_HINT, REASSIGN_LIFT_HINT, RESERVE_DATES_HINT } from "../field-hints";
import {
  adminCancelReservationAction,
  adminReserveAction,
  availableLiftsAction,
  reassignReservationAction,
  type AvailableLiftOption,
  type ReservationActionResult,
} from "./actions";
import {
  defaultManageDays,
  isReserveDateDisabled,
  notificationNotice,
  notificationResultView,
  type NotificationResultView,
  pastDays,
  reserveDoneView,
  reserveErrorView,
  reserveNotice,
  reserveOtherEnd,
  revealFilter,
  type LineNotificationLabel,
  type ReassignmentLabel,
  type ReserveDoneView,
  type ReservationFilterValues,
  type ReservationRow,
} from "./reservation-rows";
import styles from "./reservations.module.css";

export type UserOption = { id: number; name: string };
export type SiteOption = { id: number; name: string };

/** 對話框裡的自走車：「廠區＋出廠序號」，旁邊的灰字是車號和車名 */
function LiftWithDetail({ label, detail }: { label: string; detail: string }) {
  return (
    <span>
      {label}
      <Typography.Text type="secondary">　{detail}</Typography.Text>
    </span>
  );
}

/** 管理對話框裡的一筆預約：只放畫面用得到的欄位 */
export type ManagedReservation = {
  id: number;
  /** 開始日和結束日（只有一天時相同） */
  date: string;
  endDate: string;
  /** 有效的日子：取消和改派只能處理這些日子 */
  activeFrom: string;
  activeTo: string;
  liftId: number;
  /** 「預約當時的廠區＋車子現在的出廠序號」 */
  liftLabel: string;
  /** 稱呼旁邊的灰字：預約記下的車號和車名 */
  liftDetail: string;
  /** 預約人 */
  userId: number;
  userName: string;
  note: string;
  /** 最近一次的 LINE 通知；沒有紀錄時是 null */
  lineNotification: LineNotificationLabel | null;
  /** 改派狀況和經過；沒有改派過時是 null */
  reassignment: ReassignmentLabel | null;
};

/** 最近一次的 LINE 通知，發送失敗用紅字；預約列表和管理對話框共用 */
export function LineNotificationText({ notification, fontSize }: { notification: LineNotificationLabel; fontSize?: number }) {
  return (
    <Typography.Text type={notification.failed ? "danger" : "secondary"} style={{ fontSize }}>
      {notification.text}
    </Typography.Text>
  );
}

/** 車號下方的改派狀況（#174）；點文字（或用鍵盤）展開每一次改派。預約列表和管理對話框（#176）共用 */
export function ReassignmentText({ reassignment }: { reassignment: ReassignmentLabel }) {
  const [open, setOpen] = useState(false);
  const { lines, steps } = reassignment;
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

/** 某段日期（endDate 沒有給時是一天）整段都可以預約的自走車；日期改變時重新讀取 */
function useAvailableLifts(date: string | null, endDate?: string) {
  const key = date === null ? null : `${date}~${endDate ?? date}`;
  const [lifts, setLifts] = useState<{ key: string; lifts: AvailableLiftOption[] } | null>(null);
  useEffect(() => {
    if (!date || !key) return;
    let cancelled = false;
    availableLiftsAction(date, endDate).then((result) => {
      if (!cancelled) setLifts({ key, lifts: result });
    });
    return () => {
      cancelled = true;
    };
  }, [date, endDate, key]);
  const ready = key !== null && lifts?.key === key;
  return { lifts: ready ? lifts.lifts : [], loading: date !== null && !ready };
}

type ReserveValues = { dates: [Dayjs, Dayjs]; siteId?: number; liftId?: number; userId?: number; note?: string };

const toDate = (d: Dayjs) => d.format("YYYY-MM-DD");

/**
 * 管理者補登一段日期：選開始日和結束日（開始日不限制，包括過去；每段最多 14 天），
 * 再選廠區、那段日期整段可以預約的車，然後選使用者、填備註。
 * 有一天卡住時整段不成立，日期欄位列出原因和卡住的日期。
 * 從車況表點空格子開啟時，自走車已經決定（fixed），開始日預設是那一格。
 * 日期和使用者都選好後，寫明會不會發送 LINE 通知給使用者。有發送時停在完成畫面，固定顯示結果和補好的那段；
 * 沒有發送時直接關掉，只有從預約列表開啟（list）、補好的那段不在列表範圍內時，才列出那段並提示，可一鍵顯示。
 */
export function ReserveForm({
  initial,
  today,
  fixed,
  users,
  sites,
  viewerUserId,
  list,
  onLockChange,
  onCancel,
  onDone,
}: {
  initial: { date: string; siteId?: number; liftId?: number };
  /** 台灣時間的今天 */
  today: string;
  /** 車況表點空格子：廠區和自走車已經選好，只顯示不能改 */
  fixed?: { liftLabel: string; liftDetail: string };
  /** 已啟用的使用者 */
  users: UserOption[];
  /** 使用中的廠區 */
  sites: SiteOption[];
  /** 登入者的使用者 id，判斷是不是替自己補登；系統管理員是 null */
  viewerUserId: number | null;
  /** 從預約列表開啟時：補好的那段不在列表範圍內就提示（車況表不給） */
  list?: ListContext;
  /** 開始處理時鎖住對話框（見 manageModalProps），失敗或沒有發送通知時解開；有發送時一直鎖到按「完成」 */
  onLockChange: (locked: boolean) => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<ReserveValues>();
  const [pending, startTransition] = useTransition();
  // 有值時改成完成畫面（見 reserveDoneView）
  const [reserved, setReserved] = useState<ReserveDoneView | null>(null);
  // 日期選擇器正在選哪一端：決定哪些日子灰掉（#140）
  const [picking, setPicking] = useState<"start" | "end">("start");
  // 日期選擇器目前的開始日，還沒送出到表單；還沒動過時是 null（#192）
  const [pickedStart, setPickedStart] = useState<string | null>(null);
  const dates = Form.useWatch("dates", form);
  const siteId = Form.useWatch("siteId", form);
  const userId = Form.useWatch("userId", form);
  const from = dates?.[0] ? toDate(dates[0]) : null;
  const to = dates?.[1] ? toDate(dates[1]) : undefined;
  const notice = reserveNotice({ endDate: to, user: users.find((u) => u.id === userId), viewerUserId, today });
  const { lifts, loading } = useAvailableLifts(fixed ? null : from, to);
  const liftOptions = lifts
    .filter((l) => l.siteId === siteId)
    .map((l) => ({ value: l.id, label: `${liftOptionLabel(l, l.siteName)}　${l.name}` }));

  const submit = (values: ReserveValues) => {
    // 打開表單之後被停用、名單裡找不到時照樣送出，由規則模組回傳原因
    const user = users.find((u) => u.id === values.userId) ?? { id: values.userId ?? 0, name: "" };
    onLockChange(true);
    startTransition(async () => {
      const result = await adminReserveAction({
        userId: user.id,
        liftId: fixed ? (initial.liftId ?? 0) : (values.liftId ?? 0),
        date: toDate(values.dates[0]),
        endDate: toDate(values.dates[1]),
        note: values.note ?? "",
      });
      if (!result.ok) {
        onLockChange(false);
        const view = reserveErrorView(result.error);
        const errors = view.blockedDates ? [view.message, `卡住的日期：${view.blockedDates}`] : [view.message];
        if (view.field === null || (fixed && view.field === "liftId")) message.error(view.message);
        else form.setFields([{ name: view.field, errors }]);
        return;
      }
      message.success("已補登預約");
      // 是否發送以回傳的結果為準，不看送出前的預告（notice）
      const done = reserveDoneView(result, { user, viewerUserId, filter: list?.filter ?? null });
      if (!done?.notification) onLockChange(false);
      if (done) setReserved(done);
      else onDone();
    });
  };

  if (reserved) {
    return <Segments heading="補好的這段：" segments={reserved.segments} notification={reserved.notification} today={today} list={list} onDone={onDone} />;
  }

  return (
    <Form<ReserveValues>
      form={form}
      layout="vertical"
      initialValues={{ dates: [dayjs(initial.date), dayjs(initial.date)], siteId: initial.siteId, liftId: initial.liftId }}
      onFinish={submit}
      disabled={pending}
      style={{ marginTop: 20 }}
    >
      {fixed && (
        <Descriptions
          size="small"
          column={1}
          style={{ marginBottom: 16 }}
          items={[{ key: "lift", label: "自走車", children: <LiftWithDetail label={fixed.liftLabel} detail={fixed.liftDetail} /> }]}
        />
      )}
      <Form.Item
        name="dates"
        label="開始日 – 結束日"
        tooltip={formItemHint("開始日 – 結束日", RESERVE_DATES_HINT)}
        rules={[{ required: true, message: "請選擇開始日和結束日" }]}
      >
        <DateRangePicker
          aria-label="開始日和結束日"
          format="YYYY/MM/DD dd"
          allowClear={false}
          style={{ width: "100%" }}
          onFocus={(_, info) => setPicking(info.range ?? "start")}
          onCalendarChange={(range) => setPickedStart(range?.[0] ? toDate(range[0]) : null)}
          // 一段最多 RESERVATION_MAX_DAYS 天，以另一端為中心前後各 13 天，超過的日子灰掉（#140）。
          // 選擇器送出時也用這個函式驗整段，另一端怎麼決定見 reserveOtherEnd（#192）。
          // 月份、年份面板不限制，才切得到可以選的月份
          disabledDate={(current, info) => {
            if (info.type !== "date") return false;
            const other = reserveOtherEnd({ from: info.from ? toDate(info.from) : null, picking, pickedStart, formStart: from });
            return isReserveDateDisabled(toDate(current), other);
          }}
          onChange={() => {
            if (!fixed) form.setFieldValue("liftId", undefined);
          }}
        />
      </Form.Item>
      {!fixed && (
        <>
          <Form.Item name="siteId" label="廠區" rules={[{ required: true, message: "請先選擇廠區" }]}>
            <Select
              placeholder="先選擇廠區"
              options={sites.map((s) => ({ value: s.id, label: s.name }))}
              onChange={() => form.setFieldValue("liftId", undefined)}
            />
          </Form.Item>
          <Form.Item
            name="liftId"
            label="自走車"
            extra={siteId !== undefined && !loading && liftOptions.length === 0 ? "這段日期這個廠區沒有整段都可以預約的自走車" : undefined}
            rules={[{ required: true, message: "請選擇自走車" }]}
          >
            <Select
              placeholder={siteId === undefined ? "請先選擇廠區" : "選擇這段日期整段都可以預約的自走車"}
              disabled={siteId === undefined}
              loading={loading}
              options={liftOptions}
              showSearch={{ optionFilterProp: "label" }}
            />
          </Form.Item>
        </>
      )}
      <Form.Item name="userId" label="使用者" rules={[{ required: true, message: "請選擇使用者" }]}>
        <Select
          placeholder="選擇已啟用的使用者"
          options={users.map((u) => ({ value: u.id, label: u.name }))}
          showSearch={{ optionFilterProp: "label" }}
        />
      </Form.Item>
      <Form.Item name="note" label="備註">
        <Input.TextArea rows={2} maxLength={RESERVATION_NOTE_MAX_LENGTH} showCount placeholder="選填，例如到場時間" />
      </Form.Item>
      {notice && (
        <Typography.Text type="secondary" style={{ display: "block", marginBottom: 16 }}>
          {notice}
        </Typography.Text>
      )}
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending}>
          補登
        </Button>
      </Flex>
    </Form>
  );
}

/** 預約列表的篩選條件，和套用新條件（看得到全部各段）並關掉對話框的動作 */
export type ListContext = { filter: ReservationFilterValues; onReveal: (filter: ReservationFilterValues) => void };

/**
 * 處理之後這段預約拆成的各段。有段不在目前列表的篩選結果裡時提示，
 * 「顯示這段」把列表的篩選條件改成看得到全部的段（onReveal）。
 * 有發送 LINE 通知時固定顯示這次的結果，沒有剩下有效的日子時也一樣。
 */
export function Segments({
  heading,
  segments,
  today,
  notification,
  list,
  onDone,
}: {
  /** 列出各段前的說明；沒給時是「處理後這段預約是以下 N 段：」 */
  heading?: string;
  /** 補登成立但讀不到補好的那段時是 null */
  segments: ReservationRow[] | null;
  /** 台灣時間的今天：不是今年的日期加上年份 */
  today: string;
  /** 這次 LINE 通知的結果；沒有發送（補登）時不給 */
  notification?: NotificationResultView;
  list?: ListContext;
  onDone: () => void;
}) {
  const reveal = list && segments ? revealFilter(list.filter, segments) : null;
  return (
    <Flex vertical gap={16} style={{ marginTop: 20 }}>
      {notification && <Alert type={notification.type} showIcon title={notification.text} />}
      <Typography.Text>
        {segments === null
          ? "預約已補登，但讀不到補好的這段。"
          : segments.length === 0
            ? "這段預約已經沒有有效的日子。"
            : (heading ?? `處理後這段預約是以下 ${segments.length} 段：`)}
      </Typography.Text>
      {segments !== null && segments.length > 0 && (
        <Flex vertical style={{ border: "1px solid #e5e7eb", borderRadius: 8 }}>
          {segments.map((s, i) => (
            <Flex
              key={s.id}
              justify="space-between"
              gap={12}
              style={{ padding: "10px 16px", borderTop: i === 0 ? undefined : "1px solid #f1f5f9" }}
            >
              <Typography.Text strong>
                {formatShortRangeLabel({ from: s.activeFrom!, to: s.activeTo! }, today)}
                <Typography.Text type="secondary" style={{ marginLeft: 8, fontWeight: 400 }}>
                  共 {s.activeDays} 天
                </Typography.Text>
              </Typography.Text>
              <Typography.Text>
                {s.liftLabel}　{s.userName}
              </Typography.Text>
            </Flex>
          ))}
        </Flex>
      )}
      {reveal && (
        <Alert
          type="info"
          showIcon
          title={`有 ${reveal.hidden} 段不在目前的列表範圍內`}
          action={
            <Button size="small" type="link" onClick={() => list?.onReveal(reveal.filter)}>
              顯示這段
            </Button>
          }
        />
      )}
      <Flex justify="flex-end">
        <Button type="primary" onClick={onDone}>
          完成
        </Button>
      </Flex>
    </Flex>
  );
}

/**
 * 補登、管理預約、設定自走車狀態和換廠區的對話框，外層 Modal 的關閉方式：處理中和完成畫面（locked）時，右上角的叉叉、Esc 和點旁邊都不能關，
 * 只能按「完成」（或「顯示這段」），才不會漏看 LINE 通知的結果
 */
export function manageModalProps(locked: boolean): Pick<ModalProps, "closable" | "keyboard" | "mask"> {
  return locked ? { closable: false, keyboard: false, mask: { closable: false } } : {};
}

/**
 * 管理一筆有效預約：整段或挑其中連續的幾天，取消，或改派到那幾天都空著的另一台車（可以是別的廠區）；
 * 兩種都會發送 LINE 通知給預約人（自己的預約也發送），操作前寫明發給誰，處理後固定顯示結果。
 * 取消的日子包含過去時，確認視窗會提醒。處理後列出這段預約拆成的各段，有段不在目前列表範圍內時提示並可一鍵顯示。
 */
export function ManageReservation({
  reservation,
  today,
  viewerUserId,
  clickedDate,
  list,
  onLockChange,
  onClose,
  onDone,
}: {
  reservation: ManagedReservation;
  /** 台灣時間的今天 */
  today: string;
  /** 登入者的使用者 id，通知發送失敗時判斷是不是自己的預約；系統管理員是 null */
  viewerUserId: number | null;
  /** 從車況表開啟時點的那一天：預設只處理這一天（預約列表不給，預設整段） */
  clickedDate?: string;
  /** 從預約列表開啟時：處理後有段不在列表範圍內就提示（車況表不給） */
  list?: ListContext;
  /** 開始處理時鎖住對話框（見 manageModalProps），失敗時解開；成立後一直鎖到按「完成」 */
  onLockChange: (locked: boolean) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<number | undefined>(undefined);
  const [days, setDays] = useState<DateRange>(() => defaultManageDays(reservation, clickedDate));
  const [result, setResult] = useState<Extract<ReservationActionResult, { ok: true }> | null>(null);
  const notice = notificationNotice(reservation);
  const whole = days.from === reservation.activeFrom && days.to === reservation.activeTo;
  const { lifts, loading } = useAvailableLifts(days.from, days.to);
  const options = lifts
    .filter((l) => l.id !== reservation.liftId)
    .map((l) => ({ value: l.id, label: `${liftOptionLabel(l, l.siteName)}　${l.name}` }));
  const past = pastDays(days, today);
  const daysLabel = whole ? "整段" : formatShortRangeLabel(days, today);

  const run = (action: () => Promise<ReservationActionResult>, text: string) => {
    onLockChange(true);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        onLockChange(false);
        message.error(result.error.message);
        return;
      }
      message.success(text);
      setResult(result);
    });
  };

  if (result) {
    const notification = result.notification ? notificationResultView(result.notification, reservation, viewerUserId) : undefined;
    return <Segments today={today} segments={result.segments} notification={notification} list={list} onDone={onDone} />;
  }

  return (
    <Flex vertical gap={16} style={{ marginTop: 20 }}>
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: "date", label: "日期", children: formatShortRangeLabel({ from: reservation.date, to: reservation.endDate }, today) },
          ...(reservation.activeFrom !== reservation.date || reservation.activeTo !== reservation.endDate
            ? [{ key: "active", label: "有效的日子", children: formatShortRangeLabel({ from: reservation.activeFrom, to: reservation.activeTo }, today) }]
            : []),
          {
            key: "lift",
            label: "自走車",
            children: reservation.reassignment ? (
              <Flex vertical>
                <LiftWithDetail label={reservation.liftLabel} detail={reservation.liftDetail} />
                <ReassignmentText reassignment={reservation.reassignment} />
              </Flex>
            ) : (
              <LiftWithDetail label={reservation.liftLabel} detail={reservation.liftDetail} />
            ),
          },
          { key: "user", label: "預約人", children: reservation.userName },
          {
            key: "note",
            label: "備註",
            children: reservation.note ? (
              <span style={{ overflowWrap: "anywhere" }}>{reservation.note}</span>
            ) : (
              <Typography.Text type="secondary">—</Typography.Text>
            ),
          },
          ...(reservation.lineNotification
            ? [{ key: "lineNotification", label: "LINE 通知", children: <LineNotificationText notification={reservation.lineNotification} /> }]
            : []),
        ]}
      />
      <Divider style={{ margin: 0 }} />
      <div>
        <Flex gap={4} align="center">
          <Typography.Text strong>要處理的日子</Typography.Text>
          <FieldHint label="要處理的日子" text={MANAGE_DAYS_HINT} />
        </Flex>
        <Flex gap={8} align="center" wrap style={{ marginTop: 8 }}>
          <DateRangePicker
            aria-label="要處理的日子"
            format="YYYY/MM/DD dd"
            allowClear={false}
            value={[dayjs(days.from), dayjs(days.to)]}
            // 只能挑有效的日子
            disabledDate={(d) => toDate(d) < reservation.activeFrom || toDate(d) > reservation.activeTo}
            onChange={(range) => {
              if (!range?.[0] || !range[1]) return;
              setDays({ from: toDate(range[0]), to: toDate(range[1]) });
              setTarget(undefined);
            }}
            disabled={pending}
          />
          {!whole && (
            <Button
              type="link"
              onClick={() => {
                setDays(defaultManageDays(reservation));
                // 原本選的車不一定整段都空著，重新選
                setTarget(undefined);
              }}
              disabled={pending}
            >
              選整段
            </Button>
          )}
        </Flex>
      </div>
      <div>
        <Flex gap={4} align="center">
          <Typography.Text strong>改派到另一台車</Typography.Text>
          <FieldHint label="改派到另一台車" text={REASSIGN_LIFT_HINT} />
        </Flex>
        <Flex gap={8} style={{ marginTop: 8 }}>
          <Select<number>
            aria-label="改派到"
            placeholder={loading ? "讀取中…" : options.length === 0 ? "這幾天沒有其他整段都空著的車" : "選擇自走車"}
            value={target}
            onChange={setTarget}
            loading={loading}
            disabled={pending || options.length === 0}
            options={options}
            showSearch={{ optionFilterProp: "label" }}
            style={{ flex: 1, minWidth: 0 }}
          />
          <Button
            icon={<SwapOutlined />}
            disabled={target === undefined}
            loading={pending}
            onClick={() =>
              target !== undefined && run(() => reassignReservationAction(reservation.id, target, whole ? undefined : days), `已改派${whole ? "" : ` ${daysLabel}`}`)
            }
          >
            改派{whole ? "" : "這幾天"}
          </Button>
        </Flex>
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 8 }}>
          {notice}
        </Typography.Text>
      </div>
      <Divider style={{ margin: 0 }} />
      <Flex justify="space-between" gap={8}>
        <Popconfirm
          title={whole ? "取消整段預約？" : `取消 ${daysLabel}？`}
          description={
            <>
              <div>{notice}</div>
              {past && <div>包含已經過去的 {formatShortRangeLabel(past, today)}，取消後不再算使用紀錄</div>}
            </>
          }
          okText="取消預約"
          okButtonProps={{ danger: true }}
          cancelText="不要"
          onConfirm={() =>
            run(() => adminCancelReservationAction(reservation.id, whole ? undefined : days), whole ? "已取消預約" : `已取消 ${daysLabel}`)
          }
        >
          <Button danger disabled={pending}>
            {whole ? "取消整段" : "取消這幾天"}
          </Button>
        </Popconfirm>
        <Button onClick={onClose} disabled={pending}>
          關閉
        </Button>
      </Flex>
    </Flex>
  );
}
