"use client";

import {
  CheckCircleOutlined,
  DownOutlined,
  EditOutlined,
  EnvironmentOutlined,
  ExclamationCircleFilled,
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
  Row,
  Select,
  Table,
  Tag,
  Typography,
  type MenuProps,
  type TableColumnsType,
} from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { formatRangeLabel } from "@/lib/taipei-time";
import { LIFT_STATUS_LABEL, liftLabel, type Lift, type LiftStatus, type Site } from "@/reservation/types";
import {
  createLiftAction,
  moveLiftAction,
  setLiftStatusAction,
  updateLiftAction,
  type CancelledReservationItem,
  type LiftActionResult,
} from "./actions";

const STATUS: Record<LiftStatus, { label: string; color: string; dot: string }> = {
  available: { label: LIFT_STATUS_LABEL.available, color: "success", dot: "#22c55e" },
  maintenance: { label: LIFT_STATUS_LABEL.maintenance, color: "warning", dot: "#f59e0b" },
  retired: { label: LIFT_STATUS_LABEL.retired, color: "default", dot: "#94a3b8" },
};
const STATUS_ORDER: LiftStatus[] = ["available", "maintenance", "retired"];

type LiftFormValues = { siteId?: number; code: string; name: string; note?: string };

/** 管理者可以做的狀態變更：設為維修中、解除維修中、除役 */
const STATUS_CHANGE: Record<LiftStatus, { verb: string; icon: ReactNode; danger?: boolean; cascades: boolean }> = {
  maintenance: { verb: "設為維修中", icon: <ToolOutlined />, cascades: true },
  available: { verb: "解除維修中", icon: <CheckCircleOutlined />, cascades: false },
  retired: { verb: "除役", icon: <StopOutlined />, danger: true, cascades: true },
};

/** 目前狀態可以改成哪些狀態；已除役是永久的 */
const NEXT_STATUSES: Record<LiftStatus, LiftStatus[]> = {
  available: ["maintenance", "retired"],
  maintenance: ["available", "retired"],
  retired: [],
};

/** 狀態變更對話框：先確認，完成後列出被取消的預約 */
type StatusDialog =
  | { step: "confirm"; lift: Lift; to: LiftStatus }
  | { step: "done"; lift: Lift; to: LiftStatus; cancelled: CancelledReservationItem[]; notifyFailed: number };

function StatusConfirm({
  lift,
  to,
  upcoming,
  onCancel,
  onDone,
}: {
  lift: Lift;
  to: LiftStatus;
  upcoming: number;
  onCancel: () => void;
  onDone: (cancelled: CancelledReservationItem[], notifyFailed: number) => void;
}) {
  const { message } = App.useApp();
  const [pending, startTransition] = useTransition();
  const change = STATUS_CHANGE[to];

  const confirm = () =>
    startTransition(async () => {
      const result = await setLiftStatusAction(lift.id, to);
      if (!result.ok) {
        message.error(result.error.message);
        return;
      }
      onDone(result.cancelled, result.notifyFailed);
    });

  return (
    <Flex vertical gap={16} style={{ marginTop: 16 }}>
      {to === "maintenance" && (
        <Typography.Paragraph style={{ margin: 0 }}>
          維修中的自走車不能被預約，LINE 車況卡片和車況表會標示「維修中」。之後可以再解除維修中，重新開放預約。
        </Typography.Paragraph>
      )}
      {to === "retired" && (
        <Typography.Paragraph style={{ margin: 0 }}>
          除役後這台車不再出現在 LINE 車況卡片和車況表上，<Typography.Text strong>而且不能復原</Typography.Text>
          。過去的預約和操作紀錄會保留。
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
            description="系統會推播通知每位受影響的使用者，完成後列出這些預約，方便你改派。"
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

function StatusDone({
  to,
  cancelled,
  notifyFailed,
  onClose,
}: {
  to: LiftStatus;
  cancelled: CancelledReservationItem[];
  notifyFailed: number;
  onClose: () => void;
}) {
  return (
    <Flex vertical gap={16} style={{ marginTop: 16 }}>
      <Typography.Paragraph style={{ margin: 0 }}>
        已{STATUS_CHANGE[to].verb}，並取消了以下 {cancelled.length} 筆預約、推播通知預約人。
        需要改派時，點日期查看那天還能預約的自走車。
      </Typography.Paragraph>
      {notifyFailed > 0 && (
        <Alert type="error" showIcon title={`有 ${notifyFailed} 位使用者推播失敗，請另外通知他們`} />
      )}
      {/* 每筆一列：日期、預約人、查看當天可預約的車 */}
      <Flex
        vertical
        style={{ border: "1px solid #e5e7eb", borderRadius: 8, maxHeight: 320, overflowY: "auto" }}
      >
        {cancelled.map((r, i) => (
          <Flex
            key={r.id}
            align="center"
            justify="space-between"
            gap={12}
            style={{ padding: "10px 16px", borderTop: i === 0 ? undefined : "1px solid #f1f5f9" }}
          >
            <Flex gap={12} align="center" style={{ minWidth: 0 }}>
              <Typography.Text strong style={{ minWidth: 92 }}>
                {formatRangeLabel({ from: r.date, to: r.endDate })}
              </Typography.Text>
              <Typography.Text ellipsis>{r.userName}</Typography.Text>
            </Flex>
            <Link href={`/admin?date=${r.date}`} style={{ flexShrink: 0 }}>
              查看當天
            </Link>
          </Flex>
        ))}
      </Flex>
      <Flex justify="flex-end">
        <Button type="primary" onClick={onClose}>
          完成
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

function StatCard({ label, value, dot }: { label: string; value: number; dot?: string }) {
  return (
    <Card variant="borderless" styles={{ body: { padding: "16px 20px" } }}>
      <Flex align="center" gap={8}>
        {dot && <span style={{ width: 8, height: 8, borderRadius: "50%", background: dot }} />}
        <Typography.Text type="secondary">{label}</Typography.Text>
      </Flex>
      <Typography.Title level={3} style={{ margin: "6px 0 0" }}>
        {value}
      </Typography.Title>
    </Card>
  );
}

function siteOptions(sites: Site[]) {
  return sites.map((s) => ({ value: s.id, label: s.name }));
}

function LiftForm({
  editing,
  sites,
  onCancel,
  onSaved,
}: {
  editing: { mode: "create"; siteId?: number } | { mode: "edit"; lift: Lift };
  sites: Site[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<LiftFormValues>();
  const [pending, startTransition] = useTransition();
  const isEdit = editing.mode === "edit";
  const activeSites = sites.filter((s) => s.status === "active");
  const initialValues: LiftFormValues = isEdit
    ? { siteId: editing.lift.siteId, code: editing.lift.code, name: editing.lift.name, note: editing.lift.note }
    : {
        // 只有一個廠區時直接選好；正在篩選某個廠區時預設那個廠區
        siteId: editing.siteId ?? (activeSites.length === 1 ? activeSites[0].id : undefined),
        code: "",
        name: "",
        note: "",
      };

  const submit = (values: LiftFormValues) =>
    startTransition(async () => {
      const input = { name: values.name, note: values.note ?? "" };
      const result: LiftActionResult = isEdit
        ? await updateLiftAction(editing.lift.id, input)
        : await createLiftAction({ ...input, siteId: values.siteId ?? 0, code: values.code });

      if (!result.ok) {
        // 編號重複、廠區的問題顯示在欄位下方；其他錯誤用提示訊息
        if (result.error.code === "lift_code_taken") {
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
      onFinish={submit}
      disabled={pending}
      style={{ marginTop: 20 }}
    >
      <Form.Item
        name="siteId"
        label="所屬廠區"
        extra={isEdit ? "要換廠區，請用列表上的「換廠區」" : undefined}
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
        name="code"
        label="編號"
        extra={isEdit ? "編號建立後不能修改" : "同一廠區內不能重複"}
        rules={[{ required: true, whitespace: true, message: "請輸入編號" }]}
      >
        <Input maxLength={64} placeholder="例如 A-01" disabled={isEdit} />
      </Form.Item>
      <Form.Item
        name="name"
        label="名稱或描述"
        rules={[{ required: true, whitespace: true, message: "請輸入名稱或描述" }]}
      >
        <Input maxLength={255} placeholder="例如 一號自走車" />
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

function MoveForm({
  lift,
  sites,
  label,
  onCancel,
  onSaved,
}: {
  lift: Lift;
  sites: Site[];
  label: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ siteId?: number }>();
  const [pending, startTransition] = useTransition();
  const targets = sites.filter((s) => s.status === "active" && s.id !== lift.siteId);

  const submit = ({ siteId }: { siteId?: number }) =>
    startTransition(async () => {
      if (!siteId) return;
      const result = await moveLiftAction(lift.id, siteId);
      if (!result.ok) {
        // 換廠區被擋下的原因（之後還有預約、編號重複等）顯示在欄位下方
        form.setFields([{ name: "siteId", errors: [result.error.message] }]);
        return;
      }
      message.success(`已把 ${label} 換到${sites.find((s) => s.id === siteId)?.name ?? "新的廠區"}`);
      onSaved();
    });

  return (
    <Form form={form} layout="vertical" onFinish={submit} disabled={pending} style={{ marginTop: 20 }}>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 20 }}
        title="這台車之後還有有效預約時不能換廠區；過去的預約仍然算在原本的廠區。"
      />
      {targets.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="沒有其他使用中的廠區可以換">
          <Link href="/admin/sites">
            <Button>前往廠區管理</Button>
          </Link>
        </Empty>
      ) : (
        <Form.Item name="siteId" label="換到哪個廠區" rules={[{ required: true, message: "請選擇廠區" }]}>
          <Select placeholder="選擇廠區" options={siteOptions(targets)} showSearch={{ optionFilterProp: "label" }} />
        </Form.Item>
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

export function LiftsTable({
  lifts,
  sites,
  upcoming,
}: {
  lifts: Lift[];
  sites: Site[];
  upcoming: Record<number, number>;
}) {
  const sitesById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const siteOrder = useMemo(() => new Map(sites.map((s, i) => [s.id, i])), [sites]);
  const [siteFilter, setSiteFilter] = useState<number | "all">("all");
  const { message } = App.useApp();
  const router = useRouter();
  const [statusDialog, setStatusDialog] = useState<StatusDialog | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusCount, setStatusCount] = useState(0);

  const openStatus = (lift: Lift, to: LiftStatus) => {
    setStatusDialog({ step: "confirm", lift, to });
    setStatusCount((n) => n + 1);
    setStatusOpen(true);
  };

  const statusDone = (dialog: StatusDialog, cancelled: CancelledReservationItem[], notifyFailed: number) => {
    router.refresh();
    if (cancelled.length === 0) {
      message.success(`${labelOf(dialog.lift, sitesById)} 已${STATUS_CHANGE[dialog.to].verb}`);
      setStatusOpen(false);
      return;
    }
    setStatusDialog({ step: "done", lift: dialog.lift, to: dialog.to, cancelled, notifyFailed });
  };
  // 關閉時保留 editing，讓對話框的關閉動畫期間內容不會消失；openCount 讓每次開啟都重新掛載表單
  const [editing, setEditing] = useState<Editing>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const [keyword, setKeyword] = useState("");

  const counts = useMemo(() => {
    const c: Record<LiftStatus, number> = { available: 0, maintenance: 0, retired: 0 };
    for (const lift of lifts) c[lift.status]++;
    return c;
  }, [lifts]);

  // 依廠區名稱、再依編號排列；可以篩選廠區和搜尋
  const visible = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    return lifts
      .filter((l) => siteFilter === "all" || l.siteId === siteFilter)
      .filter((l) => !k || [labelOf(l, sitesById), l.name, l.note].some((v) => v.toLowerCase().includes(k)))
      .sort((a, b) => (siteOrder.get(a.siteId) ?? 0) - (siteOrder.get(b.siteId) ?? 0));
  }, [lifts, keyword, siteFilter, sitesById, siteOrder]);

  const openDialog = (next: NonNullable<Editing>) => {
    setEditing(next);
    setOpenCount((n) => n + 1);
    setDialogOpen(true);
  };
  const hasActiveSite = sites.some((s) => s.status === "active");
  // 正在篩選某個使用中的廠區時，新增的車預設放在那個廠區
  const openCreate = () =>
    openDialog({
      mode: "create",
      siteId: siteFilter !== "all" && sitesById.get(siteFilter)?.status === "active" ? siteFilter : undefined,
    });
  const saved = () => {
    setDialogOpen(false);
    router.refresh();
  };

  const columns: TableColumnsType<Lift> = [
    {
      title: "廠區＋編號",
      key: "label",
      width: 220,
      ellipsis: true,
      render: (_, lift) => (
        // 點車號進入這台車的詳細頁（基本資料、狀態和操作紀錄時間軸）
        <Link href={`/admin/lifts/${lift.id}`} title="查看這台車的詳細資料與操作紀錄">
          <Typography.Text type="secondary">{sitesById.get(lift.siteId)?.name}</Typography.Text>{" "}
          <Typography.Text strong style={{ color: "inherit" }}>
            {lift.code}
          </Typography.Text>
        </Link>
      ),
    },
    { title: "名稱或描述", dataIndex: "name", width: 240, ellipsis: true },
    {
      title: "狀態",
      dataIndex: "status",
      width: 120,
      filters: STATUS_ORDER.map((s) => ({ text: STATUS[s].label, value: s })),
      onFilter: (value, lift) => lift.status === value,
      render: (status: LiftStatus) => (
        <Tag color={STATUS[status].color} variant="filled">
          {STATUS[status].label}
        </Tag>
      ),
    },
    {
      title: "備註",
      dataIndex: "note",
      ellipsis: { showTitle: true },
      render: (note: string) => note || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: "",
      key: "actions",
      width: 270,
      fixed: "right",
      align: "right",
      render: (_, lift) => {
        const items: MenuProps["items"] = NEXT_STATUSES[lift.status].map((to) => ({
          key: to,
          label: STATUS_CHANGE[to].verb,
          icon: STATUS_CHANGE[to].icon,
          danger: STATUS_CHANGE[to].danger,
        }));
        return (
          <Flex justify="flex-end" gap={4}>
            <Button type="text" size="small" icon={<EditOutlined />} onClick={() => openDialog({ mode: "edit", lift })}>
              編輯
            </Button>
            <Button type="text" size="small" icon={<SwapOutlined />} onClick={() => openDialog({ mode: "move", lift })}>
              換廠區
            </Button>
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
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            自走車
          </Typography.Title>
          <Typography.Text type="secondary">管理所有自走車的廠區、編號、名稱與狀態</Typography.Text>
        </div>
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

      <Row gutter={[16, 16]}>
        <Col xs={12} md={6}>
          <StatCard label="全部" value={lifts.length} />
        </Col>
        {STATUS_ORDER.map((s) => (
          <Col xs={12} md={6} key={s}>
            <StatCard label={STATUS[s].label} value={counts[s]} dot={STATUS[s].dot} />
          </Col>
        ))}
      </Row>

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <Flex wrap gap={12} style={{ padding: 16 }}>
          <Select<number | "all">
            aria-label="篩選廠區"
            value={siteFilter}
            onChange={setSiteFilter}
            options={[{ value: "all", label: "全部廠區" }, ...siteOptions(sites)]}
            style={{ width: 180 }}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: "#94a3b8" }} />}
            placeholder="搜尋廠區、編號、名稱或備註"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ maxWidth: 320 }}
          />
        </Flex>
        <Table<Lift>
          rowKey="id"
          columns={columns}
          dataSource={visible}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          scroll={{ x: 1000 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={lifts.length === 0 ? "還沒有自走車" : "找不到符合的自走車"}
              >
                {lifts.length === 0 && hasActiveSite && (
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreate()}>
                    新增第一台自走車
                  </Button>
                )}
              </Empty>
            ),
          }}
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
      >
        {/* 每次開啟都重新掛載表單，不殘留上次取消時的輸入和錯誤 */}
        {editing?.mode === "move" ? (
          <MoveForm
            key={openCount}
            lift={editing.lift}
            sites={sites}
            label={labelOf(editing.lift, sitesById)}
            onCancel={() => setDialogOpen(false)}
            onSaved={saved}
          />
        ) : (
          editing && (
            <LiftForm
              key={openCount}
              editing={editing}
              sites={sites}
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
        mask={{ closable: statusDialog?.step !== "done" }}
      >
        {statusDialog?.step === "confirm" && (
          <StatusConfirm
            key={statusCount}
            lift={statusDialog.lift}
            to={statusDialog.to}
            upcoming={upcoming[statusDialog.lift.id] ?? 0}
            onCancel={() => setStatusOpen(false)}
            onDone={(cancelled, notifyFailed) => statusDone(statusDialog, cancelled, notifyFailed)}
          />
        )}
        {statusDialog?.step === "done" && (
          <StatusDone
            to={statusDialog.to}
            cancelled={statusDialog.cancelled}
            notifyFailed={statusDialog.notifyFailed}
            onClose={() => setStatusOpen(false)}
          />
        )}
      </Modal>
    </Flex>
  );
}
