"use client";

import { EditOutlined, PlusOutlined, SearchOutlined } from "@ant-design/icons";
import {
  App,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Table,
  Tag,
  Typography,
  type TableColumnsType,
} from "antd";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { LIFT_STATUS_LABEL, type Lift, type LiftStatus } from "@/reservation/types";
import { createLiftAction, updateLiftAction, type LiftActionResult } from "./actions";

const STATUS: Record<LiftStatus, { label: string; color: string; dot: string }> = {
  available: { label: LIFT_STATUS_LABEL.available, color: "success", dot: "#22c55e" },
  maintenance: { label: LIFT_STATUS_LABEL.maintenance, color: "warning", dot: "#f59e0b" },
  retired: { label: LIFT_STATUS_LABEL.retired, color: "default", dot: "#94a3b8" },
};
const STATUS_ORDER: LiftStatus[] = ["available", "maintenance", "retired"];

type LiftFormValues = { code: string; name: string; note?: string };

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

export function LiftsTable({ lifts }: { lifts: Lift[] }) {
  const { message } = App.useApp();
  const router = useRouter();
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
      width: 96,
      align: "right",
      render: (_, lift) => (
        <Button type="text" size="small" icon={<EditOutlined />} onClick={() => openDialog({ mode: "edit", lift })}>
          編輯
        </Button>
      ),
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
          scroll={{ x: 760 }}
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
    </Flex>
  );
}
