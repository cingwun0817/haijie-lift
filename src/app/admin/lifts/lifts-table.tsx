"use client";

import { EditOutlined, PlusOutlined } from "@ant-design/icons";
import { App, Button, Card, Form, Input, Modal, Table, Tag, Typography, type TableColumnsType } from "antd";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Lift, LiftStatus } from "@/reservation/types";
import { createLiftAction, updateLiftAction, type LiftActionResult } from "./actions";

const STATUS_TAG: Record<LiftStatus, { label: string; color: string }> = {
  available: { label: "可預約", color: "green" },
  maintenance: { label: "維修中", color: "orange" },
  retired: { label: "已除役", color: "default" },
};

type LiftFormValues = { code: string; name: string; note?: string };

/** 開啟中的對話框：新增，或編輯某一台 */
type Editing = { mode: "create" } | { mode: "edit"; lift: Lift } | null;

export function LiftsTable({ lifts }: { lifts: Lift[] }) {
  const { message } = App.useApp();
  const router = useRouter();
  const [form] = Form.useForm<LiftFormValues>();
  const [editing, setEditing] = useState<Editing>(null);
  const [pending, startTransition] = useTransition();

  const open = (next: NonNullable<Editing>) => setEditing(next);

  // 關閉對話框時表單會卸載，所以每次開啟都是乾淨的初始值、沒有殘留的錯誤訊息
  const initialValues: LiftFormValues =
    editing?.mode === "edit"
      ? { code: editing.lift.code, name: editing.lift.name, note: editing.lift.note }
      : { code: "", name: "", note: "" };

  const submit = (values: LiftFormValues) =>
    startTransition(async () => {
      if (!editing) return;
      const input = { name: values.name, note: values.note ?? "" };
      const result: LiftActionResult =
        editing.mode === "create"
          ? await createLiftAction({ ...input, code: values.code })
          : await updateLiftAction(editing.lift.id, input);

      if (!result.ok) {
        // 編號重複的原因顯示在編號欄位下方；其他錯誤用提示訊息
        if (result.error.code === "lift_code_taken") {
          form.setFields([{ name: "code", errors: [result.error.message] }]);
        } else {
          message.error(result.error.message);
        }
        return;
      }
      message.success(editing.mode === "create" ? "已新增自走車" : "已儲存");
      setEditing(null);
      router.refresh();
    });

  const columns: TableColumnsType<Lift> = [
    { title: "編號", dataIndex: "code", width: 140 },
    { title: "名稱或描述", dataIndex: "name" },
    {
      title: "狀態",
      dataIndex: "status",
      width: 110,
      render: (status: LiftStatus) => <Tag color={STATUS_TAG[status].color}>{STATUS_TAG[status].label}</Tag>,
    },
    {
      title: "備註",
      dataIndex: "note",
      render: (note: string) =>
        note ? (
          <Typography.Text style={{ whiteSpace: "pre-wrap" }}>{note}</Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: "操作",
      key: "actions",
      width: 90,
      render: (_, lift) => (
        <Button type="link" icon={<EditOutlined />} onClick={() => open({ mode: "edit", lift })} style={{ padding: 0 }}>
          編輯
        </Button>
      ),
    },
  ];

  return (
    <Card
      title="自走車"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => open({ mode: "create" })}>
          新增自走車
        </Button>
      }
    >
      <Table<Lift>
        rowKey="id"
        columns={columns}
        dataSource={lifts}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: "還沒有自走車，按右上角「新增自走車」開始" }}
      />

      <Modal
        title={editing?.mode === "edit" ? `編輯自走車 ${editing.lift.code}` : "新增自走車"}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        okText={editing?.mode === "edit" ? "儲存" : "新增"}
        confirmLoading={pending}
        destroyOnHidden
      >
        <Form<LiftFormValues>
          form={form}
          layout="vertical"
          initialValues={initialValues}
          onFinish={submit}
          disabled={pending}
        >
          <Form.Item
            name="code"
            label="編號"
            extra={editing?.mode === "edit" ? "編號建立後不能修改" : undefined}
            rules={[{ required: true, whitespace: true, message: "請輸入編號" }]}
          >
            <Input maxLength={64} disabled={editing?.mode === "edit"} />
          </Form.Item>
          <Form.Item
            name="name"
            label="名稱或描述"
            rules={[{ required: true, whitespace: true, message: "請輸入名稱或描述" }]}
          >
            <Input maxLength={255} />
          </Form.Item>
          <Form.Item name="note" label="備註">
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
