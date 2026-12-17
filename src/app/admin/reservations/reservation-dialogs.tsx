"use client";

import { SwapOutlined } from "@ant-design/icons";
import { App, Button, DatePicker, Descriptions, Divider, Flex, Form, Input, Popconfirm, Select, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useState, useTransition } from "react";
import { formatDateLabel, formatRangeLabel } from "@/lib/taipei-time";
import { liftLabel, RESERVATION_NOTE_MAX_LENGTH } from "@/reservation/types";
import {
  adminCancelReservationAction,
  adminReserveAction,
  availableLiftsAction,
  reassignReservationAction,
  type AvailableLiftOption,
  type ReservationActionResult,
} from "./actions";

export type UserOption = { id: number; name: string };
export type SiteOption = { id: number; name: string };

/** 管理對話框裡的一筆預約：只放畫面用得到的欄位 */
export type ManagedReservation = {
  id: number;
  /** 開始日和結束日（只有一天時相同）；取消和改派都是整段 */
  date: string;
  endDate: string;
  liftId: number;
  /** 「廠區＋編號」 */
  liftLabel: string;
  userName: string;
  note: string;
};

/** 某一天（或到 endDate 為止整段）可以預約的自走車；日期改變時重新讀取 */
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

/** 成功後的提示：推播失敗時另外提醒管理者自己通知 */
function useDoneMessage() {
  const { message } = App.useApp();
  return (result: Extract<ReservationActionResult, { ok: true }>, text: string) => {
    message.success(text);
    if (result.notifyFailed > 0) message.warning("推播通知失敗，請另外通知預約的使用者");
  };
}

type ReserveValues = { date: Dayjs; siteId?: number; liftId?: number; userId?: number; note?: string };

/**
 * 管理者補登：先選廠區、再選那天那個廠區可以預約的車，然後選使用者、填備註。
 * 從車況表點空格子開啟時，日期和自走車已經決定（fixed）。
 */
export function ReserveForm({
  initial,
  fixed,
  users,
  sites,
  onCancel,
  onDone,
}: {
  initial: { date: string; siteId?: number; liftId?: number };
  /** 車況表點空格子：日期、廠區、自走車都已經選好，只顯示不能改 */
  fixed?: { liftLabel: string };
  /** 已啟用的使用者 */
  users: UserOption[];
  /** 使用中的廠區 */
  sites: SiteOption[];
  onCancel: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const done = useDoneMessage();
  const [form] = Form.useForm<ReserveValues>();
  const [pending, startTransition] = useTransition();
  const dateValue = Form.useWatch("date", form);
  const siteId = Form.useWatch("siteId", form);
  const date = dateValue ? dateValue.format("YYYY-MM-DD") : fixed ? initial.date : null;
  const { lifts, loading } = useAvailableLifts(fixed ? null : date);
  const liftOptions = lifts
    .filter((l) => l.siteId === siteId)
    .map((l) => ({ value: l.id, label: `${liftLabel(l.siteName, l.code)}　${l.name}` }));

  const submit = (values: ReserveValues) =>
    startTransition(async () => {
      const result = await adminReserveAction({
        userId: values.userId ?? 0,
        liftId: fixed ? (initial.liftId ?? 0) : (values.liftId ?? 0),
        date: fixed ? initial.date : values.date.format("YYYY-MM-DD"),
        note: values.note ?? "",
      });
      if (!result.ok) {
        if (result.error.code === "user_has_reservation" || result.error.code === "user_not_active") {
          form.setFields([{ name: "userId", errors: [result.error.message] }]);
        } else if (!fixed && (result.error.code === "lift_taken" || result.error.code === "lift_unavailable")) {
          form.setFields([{ name: "liftId", errors: [result.error.message] }]);
        } else {
          message.error(result.error.message);
        }
        return;
      }
      done(result, "已補登預約");
      onDone();
    });

  return (
    <Form<ReserveValues>
      form={form}
      layout="vertical"
      initialValues={{ date: dayjs(initial.date), siteId: initial.siteId, liftId: initial.liftId }}
      onFinish={submit}
      disabled={pending}
      style={{ marginTop: 20 }}
    >
      {fixed ? (
        <Descriptions
          size="small"
          column={1}
          style={{ marginBottom: 16 }}
          items={[
            { key: "date", label: "日期", children: formatDateLabel(initial.date) },
            { key: "lift", label: "自走車", children: fixed.liftLabel },
          ]}
        />
      ) : (
        <>
          <Form.Item
            name="date"
            label="日期"
            extra="管理者可以補登任何日期，包括過去"
            rules={[{ required: true, message: "請選擇日期" }]}
          >
            <DatePicker
              format="YYYY/MM/DD dd"
              allowClear={false}
              style={{ width: "100%" }}
              onChange={() => form.setFieldValue("liftId", undefined)}
            />
          </Form.Item>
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
            extra={siteId !== undefined && !loading && liftOptions.length === 0 ? "這一天這個廠區沒有可以預約的自走車" : undefined}
            rules={[{ required: true, message: "請選擇自走車" }]}
          >
            <Select
              placeholder={siteId === undefined ? "請先選擇廠區" : "選擇那天可以預約的自走車"}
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
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending}>
          補登
        </Button>
      </Flex>
    </Form>
  );
}

/** 管理一筆有效預約：取消，或改派到同一天的另一台空車；兩種都會推播給預約的使用者 */
export function ManageReservation({
  reservation,
  onClose,
  onDone,
}: {
  reservation: ManagedReservation;
  onClose: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const done = useDoneMessage();
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<number | undefined>(undefined);
  const { lifts, loading } = useAvailableLifts(reservation.date, reservation.endDate);
  const options = lifts
    .filter((l) => l.id !== reservation.liftId)
    .map((l) => ({ value: l.id, label: `${liftLabel(l.siteName, l.code)}　${l.name}` }));

  const run = (action: () => Promise<ReservationActionResult>, text: string) =>
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        message.error(result.error.message);
        return;
      }
      done(result, text);
      onDone();
    });

  return (
    <Flex vertical gap={16} style={{ marginTop: 20 }}>
      <Descriptions
        size="small"
        column={1}
        items={[
          { key: "date", label: "日期", children: formatRangeLabel({ from: reservation.date, to: reservation.endDate }) },
          { key: "lift", label: "自走車", children: reservation.liftLabel },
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
        ]}
      />
      <Divider style={{ margin: 0 }} />
      <div>
        <Typography.Text strong>改派到同一天的另一台空車</Typography.Text>
        <Flex gap={8} style={{ marginTop: 8 }}>
          <Select<number>
            aria-label="改派到"
            placeholder={loading ? "讀取中…" : options.length === 0 ? "這一天沒有其他空車" : "選擇自走車"}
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
            onClick={() => target !== undefined && run(() => reassignReservationAction(reservation.id, target), "已改派")}
          >
            改派
          </Button>
        </Flex>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          改派後會推播通知 {reservation.userName}，訊息寫出新的車號
        </Typography.Text>
      </div>
      <Divider style={{ margin: 0 }} />
      <Flex justify="space-between" gap={8}>
        <Popconfirm
          title="取消這筆預約？"
          description={`會推播通知 ${reservation.userName}`}
          okText="取消預約"
          okButtonProps={{ danger: true }}
          cancelText="不要"
          onConfirm={() => run(() => adminCancelReservationAction(reservation.id), "已取消預約")}
        >
          <Button danger disabled={pending}>
            取消預約
          </Button>
        </Popconfirm>
        <Button onClick={onClose}>關閉</Button>
      </Flex>
    </Flex>
  );
}
