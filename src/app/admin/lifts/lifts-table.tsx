"use client";

import {
  CheckCircleOutlined,
  DownOutlined,
  EditOutlined,
  EnvironmentOutlined,
  ExclamationCircleFilled,
  InfoCircleOutlined,
  PlusOutlined,
  SearchOutlined,
  StopOutlined,
  SwapOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Dropdown,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Popover,
  Row,
  Select,
  Table,
  Tag,
  Tooltip,
  Typography,
  type MenuProps,
  type TableColumnsType,
} from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { LIFT_DISPLAY_STATUS_LABEL, liftLabel, type Lift, type LiftDisplayStatus, type LiftStatus, type Site } from "@/reservation/types";
import { CardList, ListCard, MoreMenu, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import { LIST_PAGE_SIZE } from "../card-list/paging";
import { formItemHint } from "../field-hint";
import { LIFT_CODE_RETIRED_HINT, liftCodeHint, sameSerialPrompt, serialNumberHint } from "../field-hints";
import { manageModalProps } from "../reservations/reservation-dialogs";
import type { CancelledReservationItem, NotifiedReservationItem } from "../reservations/reservation-rows";
import {
  LIFT_DISPLAY_STATUS_HELP,
  LIFT_DISPLAY_STATUS_ORDER,
  filterLifts,
  liftActions,
  liftCodeText,
  liftDialogLockedAfter,
  liftDisplayStatus,
  liftMenuEntries,
  liftStats,
  type LiftAction,
  type LiftFilter,
  type LiftStat,
} from "./lift-rows";
import styles from "./lifts.module.css";
import { LIFT_COLUMN_WIDTH, LIFT_TABLE_SCROLL_X } from "./table-layout";
import {
  correctLiftSerialNumberAction,
  createLiftAction,
  moveLiftAction,
  setLiftStatusAction,
  updateLiftAction,
  type LiftActionResult,
} from "./actions";
import { CancelledDone, ReservationList } from "./cancelled-reservations";

/** 顯示狀態（含進場檢查中）的標籤顏色和狀態統計的圓點 */
const STATUS: Record<LiftDisplayStatus, { label: string; color: string; dot: string }> = {
  available: { label: LIFT_DISPLAY_STATUS_LABEL.available, color: "success", dot: "#22c55e" },
  pending_check: { label: LIFT_DISPLAY_STATUS_LABEL.pending_check, color: "processing", dot: "#3b82f6" },
  maintenance: { label: LIFT_DISPLAY_STATUS_LABEL.maintenance, color: "warning", dot: "#f59e0b" },
  retired: { label: LIFT_DISPLAY_STATUS_LABEL.retired, color: "default", dot: "#94a3b8" },
};

/** 四個顯示狀態的說明，每個狀態一行；桌機表頭的 ⓘ（滑過）和手機狀態篩選旁的 ⓘ（點一下）共用 */
const STATUS_HELP = (
  <div style={{ maxWidth: 320 }}>
    {LIFT_DISPLAY_STATUS_HELP.map((h) => (
      <div key={h.status}>
        <strong>{h.label}</strong>：{h.text}
      </div>
    ))}
  </div>
);

/** 一台車的狀態標籤，用顯示狀態（沒有車號的可預約車顯示進場檢查中） */
function LiftStatusTag({ lift }: { lift: Pick<Lift, "status" | "code"> }) {
  const s = STATUS[liftDisplayStatus(lift)];
  return (
    <Tag color={s.color} variant="filled">
      {s.label}
    </Tag>
  );
}

type LiftFormValues = { siteId?: number; serialNumber: string; code: string; name: string; note?: string };

/** 管理者可以做的狀態變更：設為維修中、解除維修中、除役 */
const STATUS_CHANGE: Record<LiftStatus, { verb: string; icon: ReactNode; danger?: boolean; cascades: boolean }> = {
  maintenance: { verb: "設為維修中", icon: <ToolOutlined />, cascades: true },
  available: { verb: "解除維修中", icon: <CheckCircleOutlined />, cascades: false },
  retired: { verb: "除役", icon: <StopOutlined />, danger: true, cascades: true },
};

/** 狀態變更對話框：先確認，完成後列出被取消的預約 */
type StatusDialog =
  | { step: "confirm"; lift: Lift; to: LiftStatus }
  | { step: "done"; lift: Lift; to: LiftStatus; cancelled: NotifiedReservationItem[] };

function StatusConfirm({
  lift,
  to,
  upcoming,
  onLockChange,
  onCancel,
  onDone,
}: {
  lift: Lift;
  to: LiftStatus;
  upcoming: number;
  /** 開始處理時鎖住對話框（見 manageModalProps），處理後照 liftDialogLockedAfter 決定要不要解開 */
  onLockChange: (locked: boolean) => void;
  onCancel: () => void;
  onDone: (cancelled: NotifiedReservationItem[]) => void;
}) {
  const { message } = App.useApp();
  const [pending, startTransition] = useTransition();
  const change = STATUS_CHANGE[to];

  const confirm = () => {
    onLockChange(true);
    startTransition(async () => {
      const result = await setLiftStatusAction(lift.id, to);
      onLockChange(liftDialogLockedAfter(result));
      if (!result.ok) {
        message.error(result.error.message);
        return;
      }
      onDone(result.cancelled);
    });
  };

  return (
    <Flex vertical gap={16} style={{ marginTop: 16 }}>
      {to === "maintenance" && (
        <Typography.Paragraph style={{ margin: 0 }}>
          維修中的自走車不能被預約，LINE 車況卡片和車況表會標示「維修中」。之後可以再解除維修中，重新開放預約。
        </Typography.Paragraph>
      )}
      {to === "retired" && (
        <Typography.Paragraph style={{ margin: 0 }}>
          除役後<Typography.Text strong>不能復原</Typography.Text>
          。這台車不再出現在 LINE 車況卡片上；車況表只在過去有預約的日子列出，整排只能看。過去的預約和操作紀錄會保留。除役後只能改備註，車號仍然占用，出廠序號可以再用來新增自走車；要改請先改好再除役。
        </Typography.Paragraph>
      )}
      {to === "available" && (
        <Typography.Paragraph style={{ margin: 0 }}>
          解除後這台車重新開放預約。維修期間被取消的預約不會恢復。
        </Typography.Paragraph>
      )}
      {change.cascades &&
        (upcoming > 0 ? (
          <Alert
            type="warning"
            showIcon
            icon={<ExclamationCircleFilled />}
            title={`今天以後還有 ${upcoming} 筆有效預約，會全部取消`}
            description="系統會發送 LINE 通知給每位預約人，完成後列出這些預約和發送結果，方便你改派。"
          />
        ) : (
          <Alert type="info" showIcon title="今天以後沒有這台車的預約，不會取消任何預約。" />
        ))}
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel} disabled={pending}>
          取消
        </Button>
        <Button type="primary" danger={change.danger} loading={pending} onClick={confirm}>
          確定{change.verb}
        </Button>
      </Flex>
    </Flex>
  );
}

/** 開啟中的對話框：新增、編輯某一台，或幫某一台換廠區 */
type Editing = { mode: "create"; siteId?: number } | { mode: "edit"; lift: Lift } | { mode: "move"; lift: Lift } | null;

/** 畫面一律以「廠區＋編號」稱呼自走車 */
function labelOf(lift: Lift, sites: Map<number, Site>): string {
  return liftLabel(sites.get(lift.siteId)?.name ?? "", lift.code);
}

/** 統計的狀態圓點；「全部」沒有圓點 */
function StatDot({ stat }: { stat: LiftStat }) {
  if (stat.key === "all") return null;
  return <span className={styles.statDot} style={{ background: STATUS[stat.key].dot }} />;
}

/** 統計標籤旁邊的小字，例如「全部」的「不含已除役」 */
function StatNote({ stat }: { stat: LiftStat }) {
  if (!stat.note) return null;
  return (
    <Typography.Text type="secondary" className={styles.statNote}>
      {stat.note}
    </Typography.Text>
  );
}

/** 電腦版的統計卡片 */
function StatCard({ stat }: { stat: LiftStat }) {
  return (
    <Card variant="borderless" styles={{ body: { padding: "16px 20px" } }}>
      <Flex align="center" wrap gap="0 8px">
        <StatDot stat={stat} />
        <Typography.Text type="secondary">{stat.label}</Typography.Text>
        <StatNote stat={stat} />
      </Flex>
      <Typography.Title level={3} style={{ margin: "6px 0 0" }}>
        {stat.value}
      </Typography.Title>
    </Card>
  );
}

/** 手機的統計：全部收成一行，放不下時橫向捲動 */
function StatLine({ stats }: { stats: LiftStat[] }) {
  return (
    <div className={styles.statLine} data-lift-stats role="group" aria-label="自走車狀態統計" tabIndex={0}>
      {stats.map((stat) => (
        <span key={stat.key} className={styles.statItem}>
          <StatDot stat={stat} />
          <Typography.Text type="secondary">{stat.label}</Typography.Text>
          <StatNote stat={stat} />
          <Typography.Text strong>{stat.value}</Typography.Text>
        </span>
      ))}
    </div>
  );
}

function siteOptions(sites: Site[]) {
  return sites.map((s) => ({ value: s.id, label: s.name }));
}

function LiftForm({
  editing,
  sites,
  canCorrectSerial,
  onCancel,
  onSaved,
}: {
  editing: { mode: "create"; siteId?: number } | { mode: "edit"; lift: Lift };
  sites: Site[];
  /** 最高管理者和系統管理員可以修正出廠序號 */
  canCorrectSerial: boolean;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { message, modal } = App.useApp();
  const [form] = Form.useForm<LiftFormValues>();
  const [pending, startTransition] = useTransition();
  const isEdit = editing.mode === "edit";
  // 已除役的車只能改備註，其他欄位唯讀（伺服器端也會擋）
  const retired = isEdit && editing.lift.status === "retired";
  // 目前存在資料庫裡的出廠序號：修正成功、但其他欄位存檔失敗時，重送不會再修正一次
  const [savedSerial, setSavedSerial] = useState(isEdit ? editing.lift.serialNumber : "");
  const activeSites = sites.filter((s) => s.status === "active");
  const initialValues: LiftFormValues = isEdit
    ? {
        siteId: editing.lift.siteId,
        serialNumber: editing.lift.serialNumber,
        code: editing.lift.code ?? "",
        name: editing.lift.name,
        note: editing.lift.note,
      }
    : {
        // 只有一個廠區時直接選好；正在篩選某個廠區時預設那個廠區
        siteId: editing.siteId ?? (activeSites.length === 1 ? activeSites[0].id : undefined),
        serialNumber: "",
        code: "",
        name: "",
        note: "",
      };

  // duplicateSerialConfirmed：已經在提示裡確認過，出廠序號和其他未除役的車重複也要儲存
  const submit = (values: LiftFormValues, duplicateSerialConfirmed: boolean) =>
    startTransition(async () => {
      const input = { name: values.name, note: values.note ?? "", code: values.code ?? "" };
      let result: LiftActionResult;
      if (isEdit) {
        // 最高管理者改了出廠序號時先修正出廠序號，成功後再存其他欄位
        const serialNumber = (values.serialNumber ?? "").trim();
        result =
          canCorrectSerial && serialNumber !== savedSerial
            ? await correctLiftSerialNumberAction(editing.lift.id, serialNumber, { duplicateSerialConfirmed })
            : { ok: true };
        if (result.ok) {
          setSavedSerial(serialNumber);
          result = await updateLiftAction(editing.lift.id, input);
        }
      } else {
        result = await createLiftAction({
          ...input,
          siteId: values.siteId ?? 0,
          serialNumber: values.serialNumber,
          duplicateSerialConfirmed,
        });
      }

      if (!result.ok) {
        // 出廠序號和其他未除役的車重複時先確認；取消就回到表單，已填的內容都還在。
        // 車號重複和廠區的問題顯示在欄位下方；其他錯誤用提示訊息
        if (result.error.code === "lift_serial_unconfirmed") {
          modal.confirm({
            centered: true,
            title: "出廠序號重複",
            content: sameSerialPrompt(result.error.sameSerialLifts ?? []),
            okText: "確認儲存",
            cancelText: "取消",
            onOk: () => submit(values, true),
          });
        } else if (result.error.code === "lift_code_taken") {
          form.setFields([{ name: "code", errors: [result.error.message] }]);
        } else if (result.error.code === "site_disabled" || result.error.code === "site_not_found" || result.error.code === "site_full") {
          form.setFields([{ name: "siteId", errors: [result.error.message] }]);
        } else {
          message.error(result.error.message);
        }
        return;
      }
      message.success(isEdit ? "已儲存" : "已新增自走車");
      onSaved();
    });

  return (
    <Form<LiftFormValues>
      form={form}
      layout="vertical"
      initialValues={initialValues}
      onFinish={(values) => submit(values, false)}
      disabled={pending}
      style={{ marginTop: 20 }}
    >
      <Form.Item
        name="siteId"
        label="所屬廠區"
        extra={retired ? "已除役的車只能改備註" : isEdit ? "要換廠區，請用列表上的「換廠區」" : undefined}
        rules={[{ required: true, message: "請選擇廠區" }]}
      >
        <Select
          placeholder="選擇廠區"
          // 編輯時顯示目前的廠區（可能已停用），新增時只能選使用中的廠區
          options={siteOptions(isEdit ? sites : activeSites)}
          disabled={isEdit}
          showSearch={{ optionFilterProp: "label" }}
        />
      </Form.Item>
      <Form.Item
        name="serialNumber"
        label="出廠序號"
        tooltip={formItemHint("出廠序號", serialNumberHint(!isEdit ? "create" : retired ? "retired" : canCorrectSerial ? "correct" : "readonly"))}
        rules={[{ required: true, whitespace: true, message: "請輸入出廠序號" }]}
      >
        <Input maxLength={64} placeholder="例如 SN-20261217-001" disabled={pending || retired || (isEdit && !canCorrectSerial)} />
      </Form.Item>
      <Form.Item
        name="code"
        label="車號"
        tooltip={formItemHint("車號", retired ? LIFT_CODE_RETIRED_HINT : liftCodeHint(isEdit ? editing.lift.code : null))}
        rules={isEdit && editing.lift.code !== null ? [{ required: true, whitespace: true, message: "車號不能清空" }] : []}
      >
        <Input maxLength={64} placeholder={retired ? "沒有車號" : "例如 A-01，可以先空著"} disabled={pending || retired} />
      </Form.Item>
      <Form.Item
        name="name"
        label="名稱或描述"
        rules={[{ required: true, whitespace: true, message: "請輸入名稱或描述" }]}
      >
        <Input maxLength={255} placeholder="例如 一號自走車" disabled={pending || retired} />
      </Form.Item>
      <Form.Item name="note" label="備註">
        <Input.TextArea rows={3} placeholder="選填，例如停放位置" />
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending}>
          {isEdit ? "儲存" : "新增"}
        </Button>
      </Flex>
    </Form>
  );
}

type MoveValues = { siteId?: number; code?: string };

/**
 * 換廠區：選新廠區，可以同時填新廠區的車號（也可以先空著，成為進場檢查中）。
 * 這台車今天起還有預約時，先列出會被取消的預約讓管理者確認；確認後列出被取消的預約給管理者改派。
 */
function MoveForm({
  lift,
  sites,
  label,
  today,
  onLockChange,
  onCancel,
  onSaved,
}: {
  lift: Lift;
  sites: Site[];
  label: string;
  /** 台灣時間的今天（YYYY-MM-DD），由伺服器傳入，避免瀏覽器時區不同 */
  today: string;
  /** 開始處理時鎖住對話框（見 manageModalProps），處理後照 liftDialogLockedAfter 決定要不要解開 */
  onLockChange: (locked: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const router = useRouter();
  const [form] = Form.useForm<MoveValues>();
  const [pending, startTransition] = useTransition();
  const [step, setStep] = useState<
    | { kind: "form"; values?: MoveValues; error?: { field: "siteId" | "code"; message: string } }
    | { kind: "confirm"; values: MoveValues; affected: CancelledReservationItem[] }
    | { kind: "done"; siteName: string; cancelled: NotifiedReservationItem[] }
  >({ kind: "form" });
  const targets = sites.filter((s) => s.status === "active" && s.id !== lift.siteId);
  const siteName = (id?: number) => sites.find((s) => s.id === id)?.name ?? "新的廠區";
  // 從確認步驟回到表單時，表單是重新掛載的：掛載後才把被擋下的原因寫到欄位下方
  const formError = step.kind === "form" ? step.error : undefined;
  useEffect(() => {
    if (formError) form.setFields([{ name: formError.field, errors: [formError.message] }]);
  }, [form, formError]);

  const move = (values: MoveValues, confirmed: boolean) => {
    const { siteId } = values;
    if (!siteId) return;
    onLockChange(true);
    startTransition(async () => {
      const result = await moveLiftAction(lift.id, { siteId, code: values.code ?? "", confirmed });
      onLockChange(liftDialogLockedAfter(result));
      if (!result.ok) {
        // 換廠區被擋下的原因：車號重複顯示在車號下方，其他（廠區停用、已滿等）顯示在廠區下方；保留剛才填的內容
        setStep({
          kind: "form",
          values,
          error: { field: result.error.code === "lift_code_taken" ? "code" : "siteId", message: result.error.message },
        });
        return;
      }
      if (result.status === "needs_confirmation") {
        setStep({ kind: "confirm", values, affected: result.affected });
        return;
      }
      if (result.cancelled.length === 0) {
        message.success(`已把 ${label} 換到${siteName(siteId)}`);
        onSaved();
        return;
      }
      router.refresh();
      setStep({ kind: "done", siteName: siteName(siteId), cancelled: result.cancelled });
    });
  };

  if (step.kind === "confirm") {
    return (
      <Flex vertical gap={16} style={{ marginTop: 16 }}>
        <Alert
          type="warning"
          showIcon
          icon={<ExclamationCircleFilled />}
          title={`這台車今天起還有 ${step.affected.length} 筆預約，換到${siteName(step.values.siteId)}後會被取消`}
          description="今天起的日子會取消，過去的日子保留；系統會發送 LINE 通知給每位預約人，完成後列出這些預約和發送結果，方便你改派。"
        />
        <ReservationList items={step.affected} today={today} />
        <Flex justify="flex-end" gap={8}>
          <Button onClick={onCancel} disabled={pending}>
            取消
          </Button>
          <Button type="primary" danger loading={pending} onClick={() => move(step.values, true)}>
            確定換廠區並取消預約
          </Button>
        </Flex>
      </Flex>
    );
  }

  if (step.kind === "done") {
    return <CancelledDone change={`已把 ${label} 換到${step.siteName}`} cancelled={step.cancelled} today={today} onClose={onSaved} />;
  }

  return (
    <Form<MoveValues>
      form={form}
      layout="vertical"
      initialValues={step.values}
      onFinish={(v) => move(v, false)}
      disabled={pending}
      style={{ marginTop: 20 }}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 20 }}
        title="換廠區後車號會清空，過去的紀錄不變"
      />
      {targets.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="沒有其他使用中的廠區可以換">
          <Link href="/admin/sites">
            <Button>前往廠區管理</Button>
          </Link>
        </Empty>
      ) : (
        <>
          <Form.Item name="siteId" label="換到哪個廠區" rules={[{ required: true, message: "請選擇廠區" }]}>
            <Select placeholder="選擇廠區" options={siteOptions(targets)} showSearch={{ optionFilterProp: "label" }} />
          </Form.Item>
          <Form.Item name="code" label="新廠區的車號" tooltip={formItemHint("新廠區的車號", liftCodeHint(null))}>
            <Input maxLength={64} placeholder="例如 B-03" />
          </Form.Item>
        </>
      )}
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending} disabled={targets.length === 0}>
          換廠區
        </Button>
      </Flex>
    </Form>
  );
}

/** 「⋯」選單的項目：從 liftMenuEntries 產生，攤平列出；key 是操作的種類（狀態變更是 status:<狀態>） */
function cardMenuItems(lift: Lift): MenuProps["items"] {
  return liftMenuEntries(lift).map((e) =>
    e.kind === "divider"
      ? { type: "divider" as const, key: "divider" }
      : e.kind === "edit"
        ? { key: "edit", label: "編輯", icon: <EditOutlined /> }
        : e.kind === "move"
          ? { key: "move", label: "換廠區", icon: <SwapOutlined /> }
          : { key: `status:${e.to}`, label: STATUS_CHANGE[e.to].verb, icon: STATUS_CHANGE[e.to].icon, danger: STATUS_CHANGE[e.to].danger },
  );
}

/** 把「⋯」選單的 key 還原成操作項目 */
function actionOfKey(key: string): LiftAction {
  if (key === "edit" || key === "move") return { kind: key };
  return { kind: "status", to: key.slice("status:".length) as LiftStatus };
}

/**
 * 手機的自走車卡片：第一行廠區＋車號（進場檢查中用警示色）和狀態標籤，第二行名稱或描述，第三行出廠序號，有備註才顯示（最多兩行）。
 * 點卡片進入詳細頁；右上角的「⋯」打開操作選單，不會進入詳細頁。
 */
function LiftCard({ lift, siteName, onAction }: { lift: Lift; siteName: string; onAction: (action: LiftAction) => void }) {
  const pendingCode = lift.code === null;
  return (
    <ListCard
      title={
        // 連結用 ::after 撐滿整張卡片，點卡片任何地方都進入詳細頁
        <Link href={`/admin/lifts/${lift.id}`} className={styles.cardLink} title="查看這台車的詳細資料與操作紀錄">
          {siteName}{" "}
          <Typography.Text
            type={pendingCode ? "warning" : undefined}
            style={{ fontSize: "inherit", fontWeight: "inherit", color: pendingCode ? undefined : "inherit" }}
          >
            {liftCodeText(lift)}
          </Typography.Text>
        </Link>
      }
      tag={<LiftStatusTag lift={lift} />}
      more={
        // 「⋯」疊在連結上面，點它只打開選單
        <MoreMenu
          name={liftLabel(siteName, lift.code)}
          items={cardMenuItems(lift)}
          onSelect={(key) => onAction(actionOfKey(key))}
          className={styles.more}
        />
      }
    >
      <Typography.Text ellipsis>{lift.name}</Typography.Text>
      <Typography.Text type="secondary" className={styles.serial} ellipsis>
        {lift.serialNumber}
      </Typography.Text>
      {lift.note && <div className={cardStyles.note}>{lift.note}</div>}
    </ListCard>
  );
}

export function LiftsTable({
  lifts,
  sites,
  upcoming,
  today,
  canCorrectSerial,
}: {
  lifts: Lift[];
  sites: Site[];
  upcoming: Record<number, number>;
  /** 台灣時間的今天（YYYY-MM-DD），由伺服器傳入，避免瀏覽器時區不同 */
  today: string;
  /** 登入者能不能修正出廠序號（最高管理者和系統管理員） */
  canCorrectSerial: boolean;
}) {
  const sitesById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  // 廠區、狀態、關鍵字三個篩選值和頁碼由頁面統一管理，表格和手機的卡片清單共用；篩選條件改變時回到第 1 頁
  const [filter, setFilter] = useState<LiftFilter>({ siteId: "all", statuses: [], keyword: "" });
  const [page, setPage] = useState(1);
  const changeFilter = (next: Partial<LiftFilter>) => {
    setFilter((f) => ({ ...f, ...next }));
    setPage(1);
  };
  const { message } = App.useApp();
  const router = useRouter();
  // 設定狀態、換廠區處理中和完成畫面時鎖住，見 manageModalProps；同時只會開一個對話框，兩個共用
  const [dialogLocked, setDialogLocked] = useState(false);
  const [statusDialog, setStatusDialog] = useState<StatusDialog | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusCount, setStatusCount] = useState(0);

  const openStatus = (lift: Lift, to: LiftStatus) => {
    setStatusDialog({ step: "confirm", lift, to });
    setStatusCount((n) => n + 1);
    setStatusOpen(true);
    setDialogLocked(false);
  };

  const statusDone = (dialog: StatusDialog, cancelled: NotifiedReservationItem[]) => {
    router.refresh();
    if (cancelled.length === 0) {
      message.success(`${labelOf(dialog.lift, sitesById)} 已${STATUS_CHANGE[dialog.to].verb}`);
      setStatusOpen(false);
      return;
    }
    setStatusDialog({ step: "done", lift: dialog.lift, to: dialog.to, cancelled });
  };
  // 關閉時保留 editing，讓對話框的關閉動畫期間內容不會消失；openCount 讓每次開啟都重新掛載表單
  const [editing, setEditing] = useState<Editing>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);

  const stats = useMemo(() => liftStats(lifts), [lifts]);

  // 進場檢查中的排最前面，其餘依廠區和車號排列；可以篩選廠區、狀態，用廠區、車號、出廠序號、名稱或備註搜尋
  const visible = useMemo(() => filterLifts(lifts, sites, filter), [lifts, sites, filter]);

  const openDialog = (next: NonNullable<Editing>) => {
    setEditing(next);
    setOpenCount((n) => n + 1);
    setDialogOpen(true);
    setDialogLocked(false);
  };
  const hasActiveSite = sites.some((s) => s.status === "active");
  // 正在篩選某個使用中的廠區時，新增的車預設放在那個廠區
  const openCreate = () =>
    openDialog({
      mode: "create",
      siteId: filter.siteId !== "all" && sitesById.get(filter.siteId)?.status === "active" ? filter.siteId : undefined,
    });
  const saved = () => {
    setDialogOpen(false);
    router.refresh();
  };
  // 手機卡片「⋯」選單的操作，打開跟桌面版共用的對話框
  const runAction = (lift: Lift, action: LiftAction) => {
    if (action.kind === "edit") openDialog({ mode: "edit", lift });
    else if (action.kind === "move") openDialog({ mode: "move", lift });
    else openStatus(lift, action.to);
  };
  // 沒有車、或篩選後找不到車時的提示；表格和卡片清單共用
  const empty = (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={lifts.length === 0 ? "還沒有自走車" : "找不到符合的自走車"}>
      {lifts.length === 0 && hasActiveSite && (
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreate()}>
          新增第一台自走車
        </Button>
      )}
    </Empty>
  );

  const columns: TableColumnsType<Lift> = [
    {
      title: "廠區＋車號",
      key: "label",
      width: LIFT_COLUMN_WIDTH.label,
      ellipsis: true,
      render: (_, lift) => (
        // 點車號進入這台車的詳細頁（基本資料、狀態和操作紀錄時間軸）
        <Link href={`/admin/lifts/${lift.id}`} title="查看這台車的詳細資料與操作紀錄">
          <Typography.Text type="secondary">{sitesById.get(lift.siteId)?.name}</Typography.Text>{" "}
          <Typography.Text strong type={lift.code === null ? "warning" : undefined} style={lift.code === null ? undefined : { color: "inherit" }}>
            {liftCodeText(lift)}
          </Typography.Text>
        </Link>
      ),
    },
    {
      title: "出廠序號",
      dataIndex: "serialNumber",
      width: LIFT_COLUMN_WIDTH.serialNumber,
      ellipsis: true,
      render: (serialNumber: string, lift) => <Link href={`/admin/lifts/${lift.id}`}>{serialNumber}</Link>,
    },
    { title: "名稱或描述", dataIndex: "name", width: LIFT_COLUMN_WIDTH.name, ellipsis: true },
    {
      title: (
        <Flex align="center" gap={4}>
          狀態
          <Tooltip title={STATUS_HELP}>
            <InfoCircleOutlined aria-label="狀態說明" style={{ color: "#94a3b8" }} />
          </Tooltip>
        </Flex>
      ),
      key: "status",
      width: LIFT_COLUMN_WIDTH.status,
      // 受控的顯示狀態篩選：跟手機的狀態下拉選單改的是同一個值，篩選本身在 filterLifts 做
      filters: LIFT_DISPLAY_STATUS_ORDER.map((s) => ({ text: STATUS[s].label, value: s })),
      filteredValue: filter.statuses.length === 0 ? null : filter.statuses,
      render: (_, lift) => <LiftStatusTag lift={lift} />,
    },
    {
      title: "備註",
      dataIndex: "note",
      // 彈性欄：不設寬度，內容區比 scroll.x 寬時多出來的寬度都給備註；最小寬度 LIFT_COLUMN_WIDTH.note 算在 scroll.x 裡
      ellipsis: { showTitle: true },
      render: (note: string) => note || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: "",
      key: "actions",
      width: LIFT_COLUMN_WIDTH.actions,
      fixed: "right",
      align: "right",
      render: (_, lift) => {
        const actions = liftActions(lift);
        const items: MenuProps["items"] = actions.flatMap((a) =>
          a.kind === "status"
            ? [{ key: a.to, label: STATUS_CHANGE[a.to].verb, icon: STATUS_CHANGE[a.to].icon, danger: STATUS_CHANGE[a.to].danger }]
            : [],
        );
        return (
          <Flex justify="flex-end" gap={4}>
            {actions.map((a) =>
              a.kind === "edit" ? (
                <Button key="edit" type="text" size="small" icon={<EditOutlined />} onClick={() => openDialog({ mode: "edit", lift })}>
                  編輯
                </Button>
              ) : a.kind === "move" ? (
                <Button key="move" type="text" size="small" icon={<SwapOutlined />} onClick={() => openDialog({ mode: "move", lift })}>
                  換廠區
                </Button>
              ) : null,
            )}
            {items.length > 0 && (
              <Dropdown
                trigger={["click"]}
                placement="bottomRight"
                menu={{ items, onClick: ({ key }) => openStatus(lift, key as LiftStatus) }}
              >
                <Button type="text" size="small" aria-label={`變更 ${labelOf(lift, sitesById)} 的狀態`}>
                  狀態 <DownOutlined style={{ fontSize: 10 }} />
                </Button>
              </Dropdown>
            )}
          </Flex>
        );
      },
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          自走車
        </Typography.Title>
        {hasActiveSite && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreate()}>
            新增自走車
          </Button>
        )}
      </Flex>

      {!hasActiveSite && (
        <Alert
          type="info"
          showIcon
          icon={<EnvironmentOutlined />}
          title="新增自走車前，要先建立廠區"
          action={
            <Link href="/admin/sites">
              <Button type="primary" size="small">
                前往廠區管理
              </Button>
            </Link>
          }
        />
      )}

      <ResponsiveList
        cards={<StatLine stats={stats} />}
        table={
          <Row gutter={[16, 16]}>
            {/* 全部加上四個顯示狀態，一行五張 */}
            {stats.map((stat) => (
              <Col md={{ flex: "20%" }} key={stat.key}>
                <StatCard stat={stat} />
              </Col>
            ))}
          </Row>
        }
      />

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <ResponsiveList
          cards={
            <>
              <div className={styles.mobileFilters}>
                <div className={styles.mobileFilterRow}>
                  <Select<number | "all">
                    aria-label="篩選廠區"
                    value={filter.siteId}
                    onChange={(siteId) => changeFilter({ siteId })}
                    options={[{ value: "all", label: "全部廠區" }, ...siteOptions(sites)]}
                  />
                  {/* 跟桌面版表頭的狀態篩選共用 filter.statuses；沒有選就是全部（不含已除役） */}
                  <Flex align="center" gap={8}>
                    <Select<LiftDisplayStatus[]>
                      aria-label="篩選狀態"
                      mode="multiple"
                      allowClear
                      maxTagCount="responsive"
                      placeholder="全部（不含已除役）"
                      value={filter.statuses}
                      onChange={(statuses) => changeFilter({ statuses })}
                      options={LIFT_DISPLAY_STATUS_ORDER.map((s) => ({ value: s, label: STATUS[s].label }))}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    {/* 手機沒有滑過，點一下顯示跟桌機表頭同一段狀態說明 */}
                    <Popover content={STATUS_HELP} trigger="click" placement="bottomRight">
                      <Button type="text" size="small" icon={<InfoCircleOutlined />} aria-label="狀態說明" style={{ color: "#94a3b8" }} />
                    </Popover>
                  </Flex>
                </div>
                <Input
                  allowClear
                  prefix={<SearchOutlined style={{ color: "#94a3b8" }} />}
                  placeholder="搜尋廠區、車號、出廠序號、名稱或備註"
                  value={filter.keyword}
                  onChange={(e) => changeFilter({ keyword: e.target.value })}
                />
              </div>
              <CardList
                items={visible}
                page={page}
                onPageChange={setPage}
                empty={empty}
                renderCard={(lift) => (
                  <LiftCard
                    key={lift.id}
                    lift={lift}
                    siteName={sitesById.get(lift.siteId)?.name ?? ""}
                    onAction={(action) => runAction(lift, action)}
                  />
                )}
              />
            </>
          }
          table={
            <>
              <Flex wrap gap={12} style={{ padding: 16 }}>
                <Select<number | "all">
                  aria-label="篩選廠區"
                  value={filter.siteId}
                  onChange={(siteId) => changeFilter({ siteId })}
                  options={[{ value: "all", label: "全部廠區" }, ...siteOptions(sites)]}
                  style={{ width: 180 }}
                />
                <Input
                  allowClear
                  prefix={<SearchOutlined style={{ color: "#94a3b8" }} />}
                  placeholder="搜尋廠區、車號、出廠序號、名稱或備註"
                  value={filter.keyword}
                  onChange={(e) => changeFilter({ keyword: e.target.value })}
                  style={{ maxWidth: 320 }}
                />
              </Flex>
              <Table<Lift>
                rowKey="id"
                columns={columns}
                dataSource={visible}
                pagination={{ current: page, pageSize: LIST_PAGE_SIZE, hideOnSinglePage: true, showSizeChanger: false }}
                // 換頁和表頭的狀態篩選都寫回頁面的狀態；篩選改變時 changeFilter 回到第 1 頁
                onChange={(pagination, filters, _sorter, extra) => {
                  if (extra.action === "filter") {
                    changeFilter({ statuses: (filters.status ?? []) as LiftDisplayStatus[] });
                  } else if (extra.action === "paginate") {
                    setPage(pagination.current ?? 1);
                  }
                }}
                scroll={{ x: LIFT_TABLE_SCROLL_X }}
                locale={{ emptyText: empty }}
              />
            </>
          }
        />
      </Card>

      <Modal
        title={
          editing?.mode === "edit"
            ? `編輯自走車 ${labelOf(editing.lift, sitesById)}`
            : editing?.mode === "move"
              ? `換廠區：${labelOf(editing.lift, sitesById)}`
              : "新增自走車"
        }
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
        {...manageModalProps(dialogLocked)}
      >
        {/* 每次開啟都重新掛載表單，不殘留上次取消時的輸入和錯誤 */}
        {editing?.mode === "move" ? (
          <MoveForm
            key={openCount}
            lift={editing.lift}
            sites={sites}
            label={labelOf(editing.lift, sitesById)}
            today={today}
            onLockChange={setDialogLocked}
            onCancel={() => setDialogOpen(false)}
            onSaved={saved}
          />
        ) : (
          editing && (
            <LiftForm
              key={openCount}
              editing={editing}
              sites={sites}
              canCorrectSerial={canCorrectSerial}
              onCancel={() => setDialogOpen(false)}
              onSaved={saved}
            />
          )
        )}
      </Modal>

      <Modal
        title={
          statusDialog &&
          (statusDialog.step === "confirm"
            ? `${STATUS_CHANGE[statusDialog.to].verb}：${labelOf(statusDialog.lift, sitesById)}`
            : `${labelOf(statusDialog.lift, sitesById)} 已${STATUS_CHANGE[statusDialog.to].verb}`)
        }
        open={statusOpen}
        onCancel={() => setStatusOpen(false)}
        footer={null}
        destroyOnHidden
        {...manageModalProps(dialogLocked)}
      >
        {statusDialog?.step === "confirm" && (
          <StatusConfirm
            key={statusCount}
            lift={statusDialog.lift}
            to={statusDialog.to}
            upcoming={upcoming[statusDialog.lift.id] ?? 0}
            onLockChange={setDialogLocked}
            onCancel={() => setStatusOpen(false)}
            onDone={(cancelled) => statusDone(statusDialog, cancelled)}
          />
        )}
        {statusDialog?.step === "done" && (
          <CancelledDone
            change={`已${STATUS_CHANGE[statusDialog.to].verb}`}
            cancelled={statusDialog.cancelled}
            today={today}
            onClose={() => setStatusOpen(false)}
          />
        )}
      </Modal>
    </Flex>
  );
}
