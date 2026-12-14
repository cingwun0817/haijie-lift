"use client";

import {
  CheckCircleOutlined,
  DownOutlined,
  EditOutlined,
  ExclamationCircleFilled,
  PlusOutlined,
  SearchOutlined,
  StopOutlined,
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
  Table,
  Tag,
  Typography,
  type MenuProps,
  type TableColumnsType,
} from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { formatDateLabel } from "@/lib/taipei-time";
import { LIFT_STATUS_LABEL, type Lift, type LiftStatus } from "@/reservation/types";
import {
  createLiftAction,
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

type LiftFormValues = { code: string; name: string; note?: string };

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
                {formatDateLabel(r.date)}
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

/** 開啟中的對話框：新增，或編輯某一台 */
type Editing = { mode: "create" } | { mode: "edit"; lift: Lift } | null;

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

function LiftForm({
  editing,
  onCancel,
  onSaved,
}: {
  editing: NonNullable<Editing>;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<LiftFormValues>();
  const [pending, startTransition] = useTransition();
  const isEdit = editing.mode === "edit";
  const initialValues: LiftFormValues = isEdit
    ? { code: editing.lift.code, name: editing.lift.name, note: editing.lift.note }
    : { code: "", name: "", note: "" };

  const submit = (values: LiftFormValues) =>
    startTransition(async () => {
      const input = { name: values.name, note: values.note ?? "" };
      const result: LiftActionResult = isEdit
        ? await updateLiftAction(editing.lift.id, input)
        : await createLiftAction({ ...input, code: values.code });

      if (!result.ok) {
        // 編號重複的原因顯示在編號欄位下方；其他錯誤用提示訊息
        if (result.error.code === "lift_code_taken") {
          form.setFields([{ name: "code", errors: [result.error.message] }]);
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
        name="code"
        label="編號"
        extra={isEdit ? "編號建立後不能修改" : undefined}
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

export function LiftsTable({ lifts, upcoming }: { lifts: Lift[]; upcoming: Record<number, number> }) {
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
      message.success(`${dialog.lift.code} 已${STATUS_CHANGE[dialog.to].verb}`);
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

  const visible = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return lifts;
    return lifts.filter((l) => [l.code, l.name, l.note].some((v) => v.toLowerCase().includes(k)));
  }, [lifts, keyword]);

  const openDialog = (next: NonNullable<Editing>) => {
    setEditing(next);
    setOpenCount((n) => n + 1);
    setDialogOpen(true);
  };

  const columns: TableColumnsType<Lift> = [
    {
      title: "編號",
      dataIndex: "code",
      width: 200,
      ellipsis: true,
      sorter: (a, b) => a.code.localeCompare(b.code),
      render: (code: string) => <Typography.Text strong>{code}</Typography.Text>,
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
      width: 176,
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
            {items.length > 0 && (
              <Dropdown
                trigger={["click"]}
                placement="bottomRight"
                menu={{ items, onClick: ({ key }) => openStatus(lift, key as LiftStatus) }}
              >
                <Button type="text" size="small" aria-label={`變更 ${lift.code} 的狀態`}>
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
          <Typography.Text type="secondary">管理所有自走車的編號、名稱與狀態</Typography.Text>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openDialog({ mode: "create" })}>
          新增自走車
        </Button>
      </Flex>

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
        <Flex style={{ padding: 16 }}>
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: "#94a3b8" }} />}
            placeholder="搜尋編號、名稱或備註"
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
          scroll={{ x: 840 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={lifts.length === 0 ? "還沒有自走車" : "找不到符合的自走車"}
              >
                {lifts.length === 0 && (
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => openDialog({ mode: "create" })}>
                    新增第一台自走車
                  </Button>
                )}
              </Empty>
            ),
          }}
        />
      </Card>

      <Modal
        title={editing?.mode === "edit" ? `編輯自走車 ${editing.lift.code}` : "新增自走車"}
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
      >
        {/* 每次開啟都重新掛載表單，不殘留上次取消時的輸入和錯誤 */}
        {editing && (
          <LiftForm
            key={openCount}
            editing={editing}
            onCancel={() => setDialogOpen(false)}
            onSaved={() => {
              setDialogOpen(false);
              router.refresh();
            }}
          />
        )}
      </Modal>

      <Modal
        title={
          statusDialog &&
          (statusDialog.step === "confirm"
            ? `${STATUS_CHANGE[statusDialog.to].verb}：${statusDialog.lift.code}`
            : `${statusDialog.lift.code} 已${STATUS_CHANGE[statusDialog.to].verb}`)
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
